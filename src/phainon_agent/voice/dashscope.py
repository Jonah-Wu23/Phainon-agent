import asyncio
import os
from collections.abc import AsyncIterable, AsyncIterator
from urllib.parse import urlsplit

import dashscope

from .asr import transcribe
from .contracts import OUTPUT_RATE, AudioChunk, VoiceEvent

TTS_MODEL = 'qwen-audio-3.1-tts-plus'
_END = object()


class DashScopeSpeech:
    uses_voice_id = True

    def __init__(
        self, api_key: str, *, workspace: str, region: str, base_url: str | None = None,
    ) -> None:
        if not api_key:
            raise ValueError('请设置 DASHSCOPE_API_KEY')
        self._client = dashscope.Client(
            api_key=api_key, workspace=workspace, region=region, base_url=base_url, timeout=15,
        )
        host = base_url.removeprefix('https://') if base_url else f'{workspace}.{region}.maas.aliyuncs.com'
        self._asr_url = f'wss://{host}/api-ws/v1/inference'
        self._api_key = api_key

    @classmethod
    def from_env(cls) -> 'DashScopeSpeech':
        workspace = os.getenv('DASHSCOPE_WORKSPACE') or os.getenv('DASHSCOPE_WORKSPACE_ID') or os.getenv('WorkspaceId')
        base_url = os.getenv('DASHSCOPE_BASE_URL')
        if not base_url and (host := os.getenv('PHAINON_DASHSCOPE_HOST')):
            base_url = f'https://{host}'
        if base_url:
            parsed = urlsplit(base_url)
            host = parsed.hostname or ''
            if (parsed.scheme != 'https' or parsed.username or parsed.password or parsed.query or parsed.fragment
                    or parsed.port not in (None, 443) or not host.endswith('.maas.aliyuncs.com')):
                raise ValueError('DASHSCOPE_BASE_URL 需要百炼工作空间的 HTTPS 地域域名')
            labels = host.removesuffix('.maas.aliyuncs.com').split('.')
            if len(labels) != 2 or not all(labels):
                raise ValueError('DASHSCOPE_BASE_URL 地域域名须包含百炼工作空间')
            if workspace and workspace != labels[0]:
                raise ValueError('百炼工作空间与 DASHSCOPE_BASE_URL 中的工作空间不匹配')
            workspace = labels[0]
            base_url = f'https://{host}'
        if not workspace:
            raise ValueError('请设置 DASHSCOPE_WORKSPACE 或含工作空间的 DASHSCOPE_BASE_URL')
        return cls(os.getenv('DASHSCOPE_API_KEY') or '', workspace=workspace,
                   region=os.getenv('DASHSCOPE_REGION') or 'cn-beijing', base_url=base_url)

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
