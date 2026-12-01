import asyncio
import wave
from collections.abc import AsyncIterable, AsyncIterator
from io import BytesIO

import httpx

from .contracts import INPUT_RATE, OUTPUT_RATE, AudioChunk, VoiceEvent

_ASR = '/api/v1/asr'
_TTS = '/tts'
_MAX_RECORDING = 120 * INPUT_RATE * 2


class LocalVoiceHTTPError(RuntimeError):
    def __init__(self, service: str, response: httpx.Response) -> None:
        self.status_code = response.status_code
        super().__init__(f'{service} HTTP {response.status_code}: {response.text}')


async def _request(client: httpx.AsyncClient, service: str, method: str, url: str, **kwargs) -> httpx.Response:
    try:
        response = await client.request(method, url, **kwargs)
    except httpx.RequestError as exc:
        raise type(exc)(f'{service} {url}：{exc}', request=exc.request) from exc
    if not response.is_success:
        raise LocalVoiceHTTPError(service, response)
    return response


def pcm_wav(pcm: bytes | bytearray, sample_rate: int) -> bytes:
    output = BytesIO()
    with wave.open(output, 'wb') as wav:
        wav.setparams((1, 2, sample_rate, 0, 'NONE', 'not compressed'))
        wav.writeframes(pcm)
    return output.getvalue()


def _speaker_pcm(audio: bytes) -> bytes:
    with wave.open(BytesIO(audio), 'rb') as wav:
        rate, channels, width = wav.getframerate(), wav.getnchannels(), wav.getsampwidth()
        pcm = wav.readframes(wav.getnframes())
    if width != 2 or not pcm:
        raise ValueError('GPT-SoVITS 的 WAV 需要包含 16 位 PCM 音频')
    if rate == OUTPUT_RATE and channels == 1:
        return pcm

    import numpy as np

    samples = np.frombuffer(pcm, dtype='<i2').reshape(-1, channels).mean(axis=1)
    length = max(1, round(len(samples) * OUTPUT_RATE / rate))
    offsets = np.arange(length) * (rate / OUTPUT_RATE)
    return np.interp(offsets, np.arange(len(samples)), samples).astype('<i2').tobytes()


def _transcript(body: object) -> str:
    if isinstance(body, dict):
        for key in ('text', 'clean_text', 'raw_text', 'transcript', 'asr_text'):
            value = body.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        body = [body[key] for key in ('result', 'results', 'data', 'items', 'segments') if key in body]
    if isinstance(body, list):
        return ' '.join(text for value in body if (text := _transcript(value)))
    return ''


class LocalSpeech:
    uses_voice_id = False

    def __init__(self, sensevoice_url: str, gpt_sovits_url: str, reference: str, prompt: str) -> None:
        self._asr = sensevoice_url.rstrip('/')
        self._tts = gpt_sovits_url.rstrip('/')
        self._reference = reference
        self._prompt = prompt

    async def transcribe(self, audio: AsyncIterable[bytes]) -> AsyncIterator[VoiceEvent]:
        pcm = bytearray()
        async for chunk in audio:
            pcm.extend(chunk)
            if len(pcm) > _MAX_RECORDING:
                raise BufferError('本地识别单段录音最长 120 秒')
        if not pcm:
            return
        if len(pcm) % 2:
            raise ValueError('本地识别需要 16 kHz 单声道 PCM16')
        async with httpx.AsyncClient(timeout=60, trust_env=False) as client:
            response = await _request(
                client, 'SenseVoice', 'POST', self._asr + _ASR,
                files={'files': ('audio.wav', pcm_wav(pcm, INPUT_RATE), 'audio/wav')},
                data={'keys': 'audio', 'lang': 'zh'},
            )
        text = _transcript(response.json())
        if not text:
            raise ValueError(f'SenseVoice 未返回转写文本：{response.text}')
        yield VoiceEvent('final', text)

    async def synthesize(self, text: str, _voice_id: str) -> AsyncIterator[AudioChunk]:
        async with httpx.AsyncClient(timeout=60, trust_env=False) as client:
            response = await _request(client, 'GPT-SoVITS', 'POST', self._tts + _TTS, json={
                'text': text, 'text_lang': 'zh', 'ref_audio_path': self._reference,
                'prompt_text': self._prompt, 'prompt_lang': 'zh',
                'media_type': 'wav', 'streaming_mode': False, 'text_split_method': 'cut5',
            })
        if response.headers.get('content-type', '').startswith('application/json'):
            raise LocalVoiceHTTPError('GPT-SoVITS', response)
        pcm = await asyncio.to_thread(_speaker_pcm, response.content)
        for offset in range(0, len(pcm), OUTPUT_RATE // 5 * 2):
            yield AudioChunk(pcm[offset:offset + OUTPUT_RATE // 5 * 2])

    async def probe(self) -> None:
        async with httpx.AsyncClient(timeout=5, trust_env=False) as client:
            for service, base, route in (('SenseVoice', self._asr, _ASR), ('GPT-SoVITS', self._tts, _TTS)):
                try:
                    await _request(client, service, 'HEAD', base + route)
                except LocalVoiceHTTPError as exc:
                    if exc.status_code not in (404, 405):
                        raise
