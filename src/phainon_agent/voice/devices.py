import asyncio
import threading
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import aclosing

import numpy as np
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


class Speaker:
    def __init__(self, device: int | str | None = None) -> None:
        self._device = device
        self._lock = threading.Lock()

    async def play(
        self, audio: AsyncIterator[AudioChunk], on_playing: Callable[[], Awaitable[None]],
    ) -> None:
        async with aclosing(audio):
            # 第一块来自服务端后才占用扬声器。
            first = await anext(audio, None)
            if first is None:
                return
            stream = sd.RawOutputStream(
                device=self._device, samplerate=OUTPUT_RATE, channels=1, dtype='int16',
            )

            def write(data: bytes) -> None:
                with self._lock:
                    if stream.write(data):
                        raise BufferError('声卡播放发生缓冲下溢')

            def close(drain: bool) -> None:
                with self._lock:
                    try:
                        stream.stop() if drain else stream.abort()
                    finally:
                        stream.close()

            async def feed(chunk: AudioChunk) -> None:
                if chunk.sample_rate != OUTPUT_RATE or chunk.channels != 1 or len(chunk.pcm) % 2:
                    raise ValueError('播放需要 24 kHz 单声道 PCM16')
                block = OUTPUT_RATE // 50 * 2
                for offset in range(0, len(chunk.pcm), block):
                    await asyncio.to_thread(write, chunk.pcm[offset:offset + block])

            drain = False
            try:
                stream.start()
                await feed(first)
                await on_playing()
                async for chunk in audio:
                    await feed(chunk)
                drain = True
            finally:
                await asyncio.to_thread(close, drain)
