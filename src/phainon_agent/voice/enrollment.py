from __future__ import annotations

import asyncio
import base64
import io
import re
import wave
from pathlib import Path
from typing import TYPE_CHECKING

import httpx

from .contracts import INPUT_RATE

if TYPE_CHECKING:
    import numpy as np

TTS_MODEL = 'qwen-audio-3.1-tts-plus'
_MAX_AUDIO_BYTES = 10_000_000
_WAV_HEADER_BYTES = 44
_MAX_SECONDS = 60
_CLIP_SECONDS = 22
_POLL_SECONDS = 2
_ENROLL_TIMEOUT = 90
_WAV_REQUIRED = '请选择 WAV 格式参考音频'
_AUDIO_URI = re.compile(r'data:audio/[a-z0-9._+-]+;base64,[A-Za-z0-9+/=]*', re.IGNORECASE)


def _read_mono(source: wave.Wave_read, frames: int) -> np.ndarray:
    import numpy as np

    width, channels = source.getsampwidth(), source.getnchannels()
    raw = source.readframes(frames)
    if len(raw) != frames * width * channels:
        raise ValueError('参考音频的 WAV 数据不完整')
    if width == 1:
        pcm = (np.frombuffer(raw, dtype='u1').astype(np.float32) - 128) * 256
    elif width == 2:
        pcm = np.frombuffer(raw, dtype='<i2')
    elif width == 3:
        octets = np.frombuffer(raw, dtype='u1').reshape(-1, 3).astype(np.int32)
        packed = octets[:, 0] | (octets[:, 1] << 8) | (octets[:, 2] << 16)
        pcm = ((packed ^ 0x800000) - 0x800000).astype(np.float32) / 256
    else:
        pcm = np.frombuffer(raw, dtype='<i4').astype(np.float32) / 65_536
    return pcm.reshape(-1, channels).mean(axis=1, dtype=np.float32)


def _best_window(source: wave.Wave_read, frames: int, rate: int, clip_frames: int) -> int:
    import numpy as np

    step = max(1, rate // 10)
    scores = []
    for pos in range(0, frames, step):
        pcm = _read_mono(source, min(step, frames - pos))
        scores.append(np.sqrt(np.mean(pcm * pcm)))
    if not max(scores):
        raise ValueError('参考音频没有可用的有声片段')
    # 累加短时 RMS，让持续有声的片段比单次尖峰得分更高。
    blocks = max(1, clip_frames // step)
    cumulative = np.concatenate(([0.0], np.cumsum(scores, dtype=np.float64)))
    start = int(np.argmax(cumulative[blocks:] - cumulative[:-blocks])) * step
    return min(start, frames - clip_frames)


def prepare_reference_wav(path: Path) -> bytes:
    import numpy as np

    if path.suffix.lower() != '.wav':
        raise ValueError(_WAV_REQUIRED)
    try:
        with wave.open(str(path), 'rb') as source:
            frames, rate = source.getnframes(), source.getframerate()
            if not frames:
                raise ValueError('参考音频没有可用的采样')
            if rate < INPUT_RATE:
                raise ValueError('参考音频采样率须至少为 16 kHz')
            # 极高采样率也须保证截取后的 PCM16 WAV 不超过大小上限。
            max_rate = (_MAX_AUDIO_BYTES - _WAV_HEADER_BYTES) // (2 * _CLIP_SECONDS)
            target_rate = min(rate, max_rate)
            if (frames > _MAX_SECONDS * rate or path.stat().st_size > _MAX_AUDIO_BYTES
                    or _WAV_HEADER_BYTES + 2 * round(frames * target_rate / rate) > _MAX_AUDIO_BYTES):
                clip_frames = min(frames, _CLIP_SECONDS * rate)
                if clip_frames < frames:
                    source.setpos(_best_window(source, frames, rate, clip_frames))
                frames = clip_frames
            pcm = _read_mono(source, frames)
    except (wave.Error, EOFError):
        raise ValueError(_WAV_REQUIRED) from None

    if target_rate != rate:
        positions = np.arange(max(1, round(frames * target_rate / rate))) * (rate / target_rate)
        pcm = np.interp(positions, np.arange(frames), pcm)
    output = io.BytesIO()
    with wave.open(output, 'wb') as dest:
        dest.setparams((1, 2, target_rate, 0, 'NONE', 'not compressed'))
        dest.writeframes(np.rint(pcm).clip(-32_768, 32_767).astype('<i2').tobytes())
    return output.getvalue()


def _http_client(api_key: str, workspace: str) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=15, headers={
        'Authorization': f'Bearer {api_key}', 'X-DashScope-Workspace': workspace,
    })


def _api_error(code: object, message: object, redactions: tuple[str, ...]) -> RuntimeError:
    detail = f'百炼音色接口失败（{code}）：{message}'
    for value in redactions:
        detail = detail.replace(value, '[已隐藏]')
    return RuntimeError(_AUDIO_URI.sub('[已隐藏]', detail))


async def _customize(
    client: httpx.AsyncClient, url: str, action: str, redactions: tuple[str, ...], **fields,
) -> dict:
    response = await client.post(url, json={
        'model': 'voice-enrollment', 'input': {'action': action, **fields},
    })
    try:
        data = response.json()
    except ValueError:
        response.raise_for_status()
        raise RuntimeError('百炼音色接口未返回 JSON') from None
    if isinstance(data, dict) and data.get('code'):
        raise _api_error(data['code'], data.get('message', ''), redactions)
    response.raise_for_status()
    if not isinstance(data, dict) or not isinstance(data.get('output'), dict):
        raise RuntimeError('百炼音色接口未返回 output')
    return data['output']


async def probe_workspace(url: str, api_key: str, workspace: str) -> None:
    async with _http_client(api_key, workspace) as client:
        output = await _customize(client, url, 'list_voice', (api_key,), page_index=0, page_size=1)
        if not isinstance(output.get('voice_list'), list):
            raise RuntimeError('百炼音色接口未返回音色列表')


async def enroll_voice(path: Path, url: str, api_key: str, workspace: str) -> str:
    sample = await asyncio.to_thread(prepare_reference_wav, path)
    encoded = base64.b64encode(sample).decode('ascii')
    audio = f'data:audio/wav;base64,{encoded}'
    redactions = (audio, encoded, api_key)
    try:
        async with asyncio.timeout(_ENROLL_TIMEOUT), _http_client(api_key, workspace) as client:
            output = await _customize(
                client, url, 'create_voice', redactions,
                target_model=TTS_MODEL, prefix='phainon', audio=audio,
            )
            voice_id = output.get('voice_id')
            if not isinstance(voice_id, str) or not voice_id.strip():
                raise RuntimeError('百炼音色接口未返回有效的音色 ID')
            while True:
                output = await _customize(client, url, 'query_voice', redactions, voice_id=voice_id)
                status = output.get('status')
                if status == 'OK':
                    return voice_id
                if status != 'DEPLOYING':
                    raise _api_error(
                        output.get('code') or output.get('error_code') or status or '缺少音色状态',
                        output.get('message') or output.get('error_message') or output.get('reason') or '',
                        redactions,
                    )
                await asyncio.sleep(_POLL_SECONDS)
    except TimeoutError:
        raise TimeoutError(f'百炼音色复刻超过 {_ENROLL_TIMEOUT} 秒') from None
