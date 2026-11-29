import asyncio
from collections.abc import AsyncIterable, AsyncIterator

import dashscope

from .asr import transcribe
from .contracts import OUTPUT_RATE, AudioChunk, VoiceEvent

TTS_MODEL = 'qwen-audio-3.1-tts-plus'
_END = object()


class DashScopeSpeech:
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
