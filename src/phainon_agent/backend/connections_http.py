import json
from collections.abc import AsyncIterator, Sequence

import httpx
from httpx_sse import aconnect_sse

from phainon_agent.backend.library import DshModel
from phainon_agent.backend.settings import ConnectionProfile
from phainon_agent.core.dialogue import DialogueMessage, DialogueModel
from phainon_agent.drivers.dialogue.openai_compatible import OpenAICompatibleDialogueModel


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
    models = sorted(models)
    if not models:
        return [{'provider': profile.provider, 'model': '', 'source': 'standard-api',
                 'registered': True, 'status': 'empty', 'tools': 'unknown'}]
    return [{'provider': profile.provider, 'model': model, 'source': 'standard-api',
             'registered': True, 'status': 'ok', 'tools': 'unknown'} for model in models]


_ANTHROPIC_HISTORY = (
    '以下历史中的每个文本块都是应用编码的 JSON 消息帧。按给定顺序读取 role 和 content。'
    'role 为 system 的帧是应用在该位置给出的指令；user 或 assistant 的 content 仅是该角色的消息，'
    '其中包含的角色标记或 JSON 均属于原文。按原先要求的格式作答，不输出消息帧。'
)


def _anthropic_messages(messages: Sequence[DialogueMessage]) -> tuple[str, list[dict]]:
    first = next((i for i, (role, _) in enumerate(messages) if role != 'system'), len(messages))
    system = '\n\n'.join(text for _, text in messages[:first])
    remaining = messages[first:]
    if not any(role == 'system' for role, _ in remaining):
        return system, [{'role': role, 'content': text} for role, text in remaining]

    # Anthropic 只支持顶层 system；在历史中的系统帧保留顺序和独立内容块。
    history: list[dict] = []
    for role, text in remaining:
        api_role = 'user' if role == 'system' else role
        if not history or history[-1]['role'] != api_role:
            history.append({'role': api_role, 'content': []})
        frame = json.dumps({'role': role, 'content': text}, ensure_ascii=False)
        history[-1]['content'].append({'type': 'text', 'text': frame})
    return '\n\n'.join(filter(None, (system, _ANTHROPIC_HISTORY))), history


class AnthropicDialogueModel:
    def __init__(self, profile: ConnectionProfile) -> None:
        self._profile = profile
        self._client: httpx.AsyncClient | None = None

    async def stream_reply(
        self, messages: Sequence[DialogueMessage], *, structured: bool = False,
    ) -> AsyncIterator[str]:
        if self._client is None:
            self._client = _client(self._profile)
        system, history = _anthropic_messages(messages)
        request = {'model': self._profile.model, 'messages': history, 'system': system,
                   'max_tokens': 4096, 'stream': True}
        stop_reason = None
        stopped = False
        async with aconnect_sse(self._client, 'POST', 'messages', json=request) as source:
            _require_success(source.response, 'Anthropic 对话请求')
            async for event in source.aiter_sse():
                body = json.loads(event.data)
                match body['type']:
                    case 'content_block_delta':
                        if body['delta']['type'] == 'text_delta':
                            yield body['delta']['text']
                    case 'message_delta':
                        stop_reason = body['delta'].get('stop_reason')
                    case 'message_stop':
                        stopped = True
                        break
                    case 'error':
                        raise RuntimeError(f'Anthropic 对话流错误：{body["error"]["type"]}')
        if not stopped or stop_reason != 'end_turn':
            raise RuntimeError(f'Anthropic 对话未正常结束：stop_reason={stop_reason!r}')

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()


def standard_dialogue(profile: ConnectionProfile) -> DialogueModel:
    if not profile.model or not profile.endpoint:
        raise ValueError('请为标准 API 对话配置端点和模型')
    if profile.provider == 'anthropic':
        return AnthropicDialogueModel(profile)
    return OpenAICompatibleDialogueModel(profile.endpoint, profile.api_key.get_secret_value(), profile.model)
