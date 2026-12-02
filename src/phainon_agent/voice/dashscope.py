import asyncio
import os
import re
from collections.abc import AsyncIterable, AsyncIterator
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path
from urllib.parse import urlsplit

from .asr import transcribe
from .contracts import OUTPUT_RATE, AudioChunk, VoiceEvent
from .enrollment import TTS_MODEL, enroll_voice, probe_workspace

_END = object()
_DNS_LABEL = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
_WORKSPACE_HOST = re.compile(rf'({_DNS_LABEL})\.({_DNS_LABEL})\.maas\.aliyuncs\.com')
_INVALID_URL = '百炼服务地址须为包含工作空间和地域的 HTTPS 地址'


@dataclass(frozen=True, slots=True)
class DashScopeEndpoint:
    base_url: str
    workspace: str
    region: str

    @property
    def asr_url(self) -> str:
        return f'wss://{self.base_url.removeprefix("https://")}/api-ws/v1/inference'

    @property
    def customization_url(self) -> str:
        return f'{self.base_url}/api/v1/services/audio/tts/customization'


def parse_dashscope_base_url(value: str) -> DashScopeEndpoint:
    if any(c.isspace() or ord(c) < 32 for c in value) or '?' in value or '#' in value:
        raise ValueError(_INVALID_URL)
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        raise ValueError(_INVALID_URL) from None
    host = parsed.hostname or ''
    match = _WORKSPACE_HOST.fullmatch(host)
    if (parsed.scheme != 'https' or parsed.username is not None or port not in (None, 443)
            or parsed.path not in ('', '/', '/api/v1', '/api/v1/') or match is None):
        raise ValueError(_INVALID_URL)
    workspace, region = match.groups()
    return DashScopeEndpoint(f'https://{host}', workspace, region)


def resolve_dashscope_endpoint(base_url: str | None = None) -> DashScopeEndpoint:
    if base_url is not None:
        return parse_dashscope_base_url(base_url)

    workspace = os.getenv('DASHSCOPE_WORKSPACE') or os.getenv('DASHSCOPE_WORKSPACE_ID') or os.getenv('WorkspaceId')
    base_url = os.getenv('DASHSCOPE_BASE_URL')
    if not base_url and (host := os.getenv('PHAINON_DASHSCOPE_HOST')):
        base_url = f'https://{host}'
    if base_url:
        endpoint = parse_dashscope_base_url(base_url)
        if workspace and workspace != endpoint.workspace:
            raise ValueError('百炼工作空间与 DASHSCOPE_BASE_URL 中的工作空间不匹配')
        return endpoint
    if not workspace:
        raise ValueError('请设置 DASHSCOPE_WORKSPACE 或含工作空间的 DASHSCOPE_BASE_URL')
    region = os.getenv('DASHSCOPE_REGION') or 'cn-beijing'
    return parse_dashscope_base_url(f'https://{workspace}.{region}.maas.aliyuncs.com')


class DashScopeSpeech:
    uses_voice_id = True

    def __init__(self, api_key: str, *, base_url: str | None = None) -> None:
        if not api_key:
            raise ValueError('请设置 DASHSCOPE_API_KEY')
        self._endpoint = resolve_dashscope_endpoint(base_url)
        self._asr_url = self._endpoint.asr_url
        self._api_key = api_key

    @classmethod
    def from_env(
        cls, *, api_key: str | None = None, base_url: str | None = None,
    ) -> 'DashScopeSpeech':
        return cls(os.getenv('DASHSCOPE_API_KEY', '') if api_key is None else api_key, base_url=base_url)

    @cached_property
    def _client(self):
        import dashscope

        endpoint = self._endpoint
        return dashscope.Client(
            api_key=self._api_key, workspace=endpoint.workspace, region=endpoint.region,
            base_url=endpoint.base_url, timeout=15,
        )

    async def probe(self) -> None:
        await probe_workspace(self._endpoint.customization_url, self._api_key, self._endpoint.workspace)

    async def enroll(self, path: Path) -> str:
        return await enroll_voice(
            path, self._endpoint.customization_url, self._api_key, self._endpoint.workspace,
        )

    def transcribe(self, audio: AsyncIterable[bytes]) -> AsyncIterator[VoiceEvent]:
        return transcribe(audio, self._asr_url, self._api_key)

    async def synthesize(self, text: str, voice_id: str) -> AsyncIterator[AudioChunk]:
        session = self._client.audio.tts.connect(
            model=TTS_MODEL, voice=voice_id, format='pcm', sample_rate=OUTPUT_RATE,
            parameters={'enable_markdown_filter': True},
        )
        finished = False
        try:
            await asyncio.to_thread(session.start)
            await asyncio.to_thread(session.send_text, text)
            await asyncio.to_thread(session.stop)
            chunks = session.audio_chunks()
            while (chunk := await asyncio.to_thread(next, chunks, _END)) is not _END:
                if chunk:
                    yield AudioChunk(chunk)
            finished = True
        finally:
            await asyncio.to_thread(session.close if finished else session.cancel)
