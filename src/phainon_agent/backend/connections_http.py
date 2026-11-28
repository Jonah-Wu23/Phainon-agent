import json
from collections.abc import AsyncIterator, Sequence

import httpx
from httpx_sse import aconnect_sse

from phainon_agent.backend.library import DshModel
from phainon_agent.backend.settings import ConnectionProfile
from phainon_agent.core.dialogue import CharacterTurn, DialogueMessage, DialogueModel
from phainon_agent.drivers.dialogue.openai_compatible import OpenAICompatibleDialogueModel
from phainon_agent.drivers.dialogue.structured import CharacterTurnStream


def _client(profile: ConnectionProfile) -> httpx.AsyncClient:
    if not profile.endpoint:
        raise ValueError('请为标准 API 配置端点')
    key = profile.api_key.get_secret_value()
    headers = {'anthropic-version': '2023-06-01'} if profile.provider == 'anthropic' else {}
    if key:
        if profile.provider == 'anthropic':
            headers['x-api-key'] = key
        else:
            headers['Authorization'] = f'Bearer {key}'
    return httpx.AsyncClient(base_url=f'{profile.endpoint}/', headers=headers,
                             timeout=httpx.Timeout(90, connect=10))


def _require_success(response: httpx.Response, action: str) -> None:
    if not response.is_success:
        raise RuntimeError(f'{action}返回 HTTP {response.status_code}')


async def list_standard_models(profile: ConnectionProfile) -> list[DshModel]:
    async with _client(profile) as client:
        cursor = None
        models = set()
        while True:
            response = await client.get('models', params={'after_id': cursor} if cursor else None)
            _require_success(response, '标准 API 模型列表请求')
            body = response.json()
            models.update(row['id'] for row in body['data'])
            if profile.provider != 'anthropic' or not body.get('has_more'):
                break
            cursor = body['last_id']
    return [{'provider': profile.provider, 'model': model} for model in sorted(models)]


class AnthropicDialogueModel:
    def __init__(self, profile: ConnectionProfile) -> None:
        self._profile = profile
        self._client: httpx.AsyncClient | None = None

    async def stream_reply(self, messages: Sequence[DialogueMessage]) -> AsyncIterator[str | CharacterTurn]:
        if any(role == 'system' for role, _ in messages[1:]):
            raise ValueError('当前 Anthropic 适配器无法原位发送历史中的 system 消息，请选择支持该格式的标准 API')
        if self._client is None:
            self._client = _client(self._profile)
        system = messages[0][1] if messages and messages[0][0] == 'system' else ''
        history = [{'role': role, 'content': text} for role, text in messages if role != 'system']
        request = {'model': self._profile.model, 'messages': history, 'system': system,
                   'max_tokens': 4096, 'stream': True}
        turn = CharacterTurnStream()
        stop_reason = None
        stopped = False
        async with aconnect_sse(self._client, 'POST', 'messages', json=request) as source:
            _require_success(source.response, 'Anthropic 对话请求')
            async for event in source.aiter_sse():
                body = json.loads(event.data)
                match body['type']:
                    case 'content_block_delta':
                        if body['delta']['type'] == 'text_delta':
                            if delta := turn.feed(body['delta']['text']):
                                yield delta
                    case 'message_delta':
                        stop_reason = body['delta'].get('stop_reason')
                    case 'message_stop':
                        stopped = True
                        break
                    case 'error':
                        raise RuntimeError(f'Anthropic 对话流错误：{body["error"]["type"]}')
        if not stopped or stop_reason != 'end_turn':
            raise RuntimeError(f'Anthropic 对话未正常结束：stop_reason={stop_reason!r}')
        yield turn.finish()

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()


def standard_dialogue(profile: ConnectionProfile) -> DialogueModel:
    if not profile.model or not profile.endpoint:
        raise ValueError('请为标准 API 对话配置端点和模型')
    if profile.provider == 'anthropic':
        return AnthropicDialogueModel(profile)
    return OpenAICompatibleDialogueModel(profile.endpoint, profile.api_key.get_secret_value(), profile.model)
