import json
import os
from collections.abc import AsyncIterator, Sequence
from pathlib import Path

import httpx
from dotenv import dotenv_values
from httpx_sse import aconnect_sse

from phainon_agent.core.dialogue import CharacterTurn, DialogueMessage
from phainon_agent.drivers.dialogue.structured import CharacterTurnStream


class OpenAICompatibleDialogueModel:
    def __init__(
        self, base_url: str = '', api_key: str = '', model: str = '', *, env_file: Path | None = None,
    ) -> None:
        self._settings = (base_url, api_key, model) if base_url or api_key or model else None
        self._env_file = env_file
        self._client: httpx.AsyncClient | None = None
        self.model = model

    @classmethod
    def from_env(cls, env_file: Path | None = None) -> 'OpenAICompatibleDialogueModel':
        return cls(env_file=env_file)

    @staticmethod
    def _load_settings(env_file: Path | None) -> tuple[str, str, str]:
        keys = ('BASE_URL', 'API_KEY', 'MODEL')
        prefixes = ('PHAINON_DIALOGUE_', 'PAIR_HARNESS_DIALOGUE_')
        configured_path = os.getenv('PHAINON_DIALOGUE_ENV_FILE')
        if env_file is None:
            if configured_path:
                env_file = Path(configured_path)
            elif Path('.env').is_file():
                env_file = Path('.env')
        values = dotenv_values(env_file.resolve(strict=True), interpolate=False, encoding='utf-8-sig') if env_file else {}
        for prefix in prefixes:
            names = [prefix + key for key in keys]
            settings = [os.environ.get(name, values.get(name)) for name in names]
            if any(settings):
                base_url, api_key, model = settings
                return base_url or '', api_key or '', model or ''
        raise ValueError('角色对话需要配置 PHAINON_DIALOGUE_BASE_URL 与 PHAINON_DIALOGUE_MODEL')

    def _connect(self) -> httpx.AsyncClient:
        if self._client is None:
            base_url, api_key, model = self._settings or self._load_settings(self._env_file)
            if not base_url or not model:
                raise ValueError('角色对话需要配置 BASE_URL 与 MODEL')
            self._client = httpx.AsyncClient(
                base_url=base_url.rstrip('/') + '/',
                headers={'Authorization': f'Bearer {api_key}'} if api_key else {},
                timeout=httpx.Timeout(90, connect=10),
            )
            self.model = model
        return self._client

    def _request_body(self, messages: Sequence[DialogueMessage]) -> dict[str, object]:
        return {
            'model': self.model,
            'messages': [{'role': role, 'content': text} for role, text in messages],
            'response_format': {'type': 'json_object'},
            'stream': True,
        }

    async def stream_reply(self, messages: Sequence[DialogueMessage]) -> AsyncIterator[str | CharacterTurn]:
        client = self._connect()
        request = self._request_body(messages)
        turn = CharacterTurnStream()
        stop = None
        async with aconnect_sse(client, 'POST', 'chat/completions', json=request) as source:
            if not source.response.is_success:
                raise RuntimeError(f'角色对话请求返回 HTTP {source.response.status_code}')
            async for event in source.aiter_sse():
                if event.data == '[DONE]':
                    break
                body = json.loads(event.data)
                if 'error' in body:
                    error = body['error']
                    raise RuntimeError(f"角色对话供应商流错误：{error.get('code', error.get('type'))}")
                if not body['choices']:
                    continue
                choice = body['choices'][0]
                if choice['finish_reason'] is not None:
                    stop = choice['finish_reason']
                chunk = choice['delta'].get('content')
                if not chunk:
                    continue
                if delta := turn.feed(chunk):
                    yield delta
        if stop != 'stop':
            raise RuntimeError(f'角色对话未正常结束：finish_reason={stop!r}')
        yield turn.finish()

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()
