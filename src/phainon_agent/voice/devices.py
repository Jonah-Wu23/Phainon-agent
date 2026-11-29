import asyncio
import math
import sys
from array import array
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import aclosing
from queue import Empty, SimpleQueue

import sounddevice as sd

from .contracts import INPUT_RATE, OUTPUT_RATE, AudioChunk


class Microphone:
    def __init__(self, device: int | str | None = None) -> None:
        self._device = device
        self._stream: sd.RawInputStream | None = None
        self._queue: asyncio.Queue[bytes | Exception | None] = asyncio.Queue(maxsize=512)
        self._failed = False

    async def start(self) -> None:
        loop = asyncio.get_running_loop()

        def enqueue(item: bytes | Exception) -> None:
            if self._failed:
                return
            if self._queue.full():
                self._queue.get_nowait()
                item = BufferError('麦克风音频缓冲区已满')
            self._failed = isinstance(item, Exception)
            self._queue.put_nowait(item)

        def open_stream() -> sd.RawInputStream:
            import numpy as np

            info = sd.query_devices(self._device, 'input')
            native_rate = round(info['default_samplerate'])
            blocksize = round(native_rate / 50)

            def receive(data, frames, _time, status) -> None:
                if status.input_overflow:
                    loop.call_soon_threadsafe(enqueue, BufferError(str(status)))
                    raise sd.CallbackAbort
                pcm = bytes(data)
                if native_rate != INPUT_RATE:
                    samples = np.frombuffer(pcm, dtype='<i2')
                    count = round(frames * INPUT_RATE / native_rate)
                    positions = np.arange(count) * (native_rate / INPUT_RATE)
                    pcm = np.interp(positions, np.arange(frames), samples).astype('<i2').tobytes()
                loop.call_soon_threadsafe(enqueue, pcm)

            stream = sd.RawInputStream(
                device=self._device, samplerate=native_rate, channels=1, dtype='int16',
                blocksize=blocksize, callback=receive,
            )
            try:
                stream.start()
            except BaseException:
                stream.close()
                raise
            return stream

        # 等待原生开流完成，调用方取消时也能拿到并关掉句柄。
        opening = asyncio.create_task(asyncio.to_thread(open_stream))
        try:
            self._stream = await asyncio.shield(opening)
        except asyncio.CancelledError:
            self._stream = await opening
            await self.stop()
            raise

    async def stop(self) -> None:
        stream, self._stream = self._stream, None
        if stream is None:
            return
        try:
            await asyncio.to_thread(stream.close)
        finally:
            if not self._failed:
                if self._queue.full():
                    self._queue.get_nowait()
                    self._queue.put_nowait(BufferError('麦克风关闭前音频缓冲区已满'))
                else:
                    self._queue.put_nowait(None)

    async def chunks(self) -> AsyncIterator[bytes]:
        while (item := await self._queue.get()) is not None:
            if isinstance(item, Exception):
                raise item
            yield item


async def _play_pcm(
    device: int | str | None,
    audio: AsyncIterator[AudioChunk],
    first: AudioChunk,
    on_playing: Callable[[], Awaitable[None]],
    on_energy: Callable[[float], Awaitable[None]] | None,
) -> None:
    loop = asyncio.get_running_loop()
    frames = OUTPUT_RATE // 30
    frame_duration = frames / OUTPUT_RATE
    blocksize = frames * 2
    silence = bytes(blocksize)
    blocks: SimpleQueue[tuple[bytes, float] | None] = SimpleQueue()
    slots = asyncio.Semaphore(8)
    reports: asyncio.Queue[tuple[float, bool, float] | Exception | None] = asyncio.Queue()
    has_audio = False

    async def enqueue(pcm: bytes) -> None:
        energy = 0.0
        if on_energy is not None:
            samples = array('h')
            samples.frombytes(pcm)
            if sys.byteorder != 'little':
                samples.byteswap()
            energy = min(1.0, math.sqrt(sum(sample * sample for sample in samples) / len(samples)) / 8192)
        await slots.acquire()
        blocks.put((pcm, energy))

    async def feed() -> None:
        pending = bytearray()
        chunk = first
        while chunk is not None:
            if chunk.sample_rate != OUTPUT_RATE or chunk.channels != 1 or len(chunk.pcm) % 2:
                raise ValueError('播放需要 24 kHz 单声道 PCM16')
            pending.extend(chunk.pcm)
            complete = len(pending) // blocksize * blocksize
            for offset in range(0, complete, blocksize):
                await enqueue(bytes(pending[offset:offset + blocksize]))
            del pending[:complete]
            chunk = await anext(audio, None)
        if pending:
            await enqueue(bytes(pending).ljust(blocksize, b'\0'))
        blocks.put(None)

    def play_block(output, _frames, clock, status) -> None:
        nonlocal has_audio
        if status.output_underflow:
            error = BufferError('声卡播放发生缓冲下溢')
            loop.call_soon_threadsafe(reports.put_nowait, error)
            raise sd.CallbackAbort
        started = False
        try:
            block = blocks.get_nowait()
        except Empty:
            pcm, energy = silence, 0.0
        else:
            if block is None:
                output[:] = silence
                raise sd.CallbackStop
            loop.call_soon_threadsafe(slots.release)
            pcm, energy = block
            started = not has_audio
            has_audio = True
        output[:] = pcm
        if started or (has_audio and on_energy is not None):
            # PortAudio 给出这块 PCM 预计到达扬声器的时间，与 asyncio 时钟只换算时间差。
            play_at = loop.time() + (clock.outputBufferDacTime - clock.currentTime)
            loop.call_soon_threadsafe(reports.put_nowait, (play_at, started, energy))

    async def report() -> None:
        while (item := await reports.get()) is not None:
            if isinstance(item, Exception):
                raise item
            play_at, started, energy = item
            await asyncio.sleep(max(0, play_at - loop.time()))
            if started:
                await on_playing()
            # 首帧与末尾归零保留；积压的中间帧过了 DAC 播放区间就跳过。
            if on_energy is not None and (started or loop.time() < play_at + frame_duration):
                await on_energy(energy)

    def finished() -> None:
        loop.call_soon_threadsafe(reports.put_nowait, None)

    stream = sd.RawOutputStream(
        device=device, samplerate=OUTPUT_RATE, channels=1, dtype='int16',
        blocksize=frames, callback=play_block, finished_callback=finished,
    )

    def close(drain: bool) -> None:
        try:
            stream.stop() if drain else stream.abort()
        finally:
            stream.close()

    jobs = (asyncio.create_task(feed()), asyncio.create_task(report()))
    drain = False
    try:
        stream.start()
        await asyncio.gather(*jobs)
        drain = True
    finally:
        for job in jobs:
            job.cancel()
        try:
            try:
                await asyncio.to_thread(close, drain)
            finally:
                if on_energy is not None:
                    await on_energy(0.0)
        finally:
            await asyncio.gather(*jobs, return_exceptions=True)


class Speaker:
    def __init__(self, device: int | str | None = None) -> None:
        self._device = device

    async def play(
        self, audio: AsyncIterator[AudioChunk], on_playing: Callable[[], Awaitable[None]],
        *, on_energy: Callable[[float], Awaitable[None]] | None = None,
    ) -> None:
        async with aclosing(audio):
            # 第一块来自服务端后才占用扬声器。
            first = await anext(audio, None)
            if first is not None:
                await _play_pcm(self._device, audio, first, on_playing, on_energy)
