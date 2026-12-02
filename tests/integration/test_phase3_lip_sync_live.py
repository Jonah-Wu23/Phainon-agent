import asyncio
import os
import wave
from collections.abc import AsyncIterator
from pathlib import Path

import pytest

from phainon_agent.voice.contracts import OUTPUT_RATE, AudioChunk


@pytest.mark.skipif(
    os.name != 'nt' or os.getenv('PHAINON_LIVE_SPEAKER') != '1',
    reason='需要显式启用 Windows 音频设备快测',
)
@pytest.mark.parametrize('mode', ['natural-end', 'interrupt', 'report-lag', 'invalid-pcm'])
async def test_real_speaker_publishes_energy_and_clears(mode: str) -> None:
    interrupt = mode == 'interrupt'
    import numpy as np

    from phainon_agent.voice.devices import Speaker

    path = Path(os.environ['WINDIR']) / 'Media' / 'Windows Ding.wav'
    with wave.open(str(path), 'rb') as source:
        assert source.getsampwidth() == 2
        rate = source.getframerate()
        raw = source.readframes(source.getnframes())
        mono = np.frombuffer(raw, dtype='<i2').reshape(-1, source.getnchannels()).mean(axis=1)
    count = round(len(mono) * OUTPUT_RATE / rate)
    pcm = np.interp(np.arange(count) * rate / OUTPUT_RATE, np.arange(len(mono)), mono)
    data = pcm.astype('<i2').tobytes()

    audio_closed = asyncio.Event()

    async def audio() -> AsyncIterator[AudioChunk]:
        try:
            # 用不同的输入分块长度检验重组时不会丢采样。
            for offset in range(0, len(data), 2468):
                yield AudioChunk(data[offset:offset + 2468])
            if mode == 'invalid-pcm':
                await audible.wait()
                yield AudioChunk(raw, sample_rate=rate)
        finally:
            if interrupt:
                await audio_closed.wait()

    loop = asyncio.get_running_loop()
    frames = []
    started = []
    audible = asyncio.Event()
    cleared = asyncio.Event()
    cancelling = False

    async def playing() -> None:
        started.append(loop.time())
        if mode == 'report-lag':
            # 暂停报告回调，声卡仍按 DAC 时钟播放。
            await asyncio.sleep(0.24)

    async def energy(value: float) -> None:
        frames.append((loop.time(), value))
        if value > 0.02:
            audible.set()
        if cancelling and value == 0.0:
            cleared.set()

    async with asyncio.timeout(5):
        task = asyncio.create_task(Speaker().play(audio(), playing, on_energy=energy))
        if interrupt:
            await audible.wait()
            cancelling = True
            task.cancel()
            try:
                await cleared.wait()
            finally:
                audio_closed.set()
            with pytest.raises(asyncio.CancelledError):
                await task
        elif mode == 'invalid-pcm':
            with pytest.raises(ValueError, match='24 kHz'):
                await task
        else:
            await task

    assert len(started) == 1 and started[0] <= frames[0][0]
    assert all(0 <= value <= 1 for _, value in frames)
    assert max(value for _, value in frames) > 0.02
    assert frames[-1][1] == 0.0
    if mode in ('natural-end', 'report-lag'):
        assert frames[-2][0] - started[0] >= count / OUTPUT_RATE - 0.07
    if mode == 'natural-end':
        assert len(frames) >= count / (OUTPUT_RATE / 30) - 2
    elif mode == 'report-lag':
        assert len(frames) < count / (OUTPUT_RATE / 30) - 2
