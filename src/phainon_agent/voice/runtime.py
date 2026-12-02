import asyncio
import os
from collections import deque
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import aclosing, suppress
from pathlib import Path
from typing import TYPE_CHECKING

from phainon_agent.core.dialogue import CharacterTurn

from .contracts import AudioChunk, CharacterSpeech, SpeechProvider, VoiceEvent, VoicePolicy

if TYPE_CHECKING:
    from .devices import Microphone

EventSink = Callable[[VoiceEvent], Awaitable[None]]


async def pcm_frames(frames: asyncio.Queue[bytes | None]) -> AsyncIterator[bytes]:
    while (frame := await frames.get()) is not None:
        yield frame


async def cancel_task(task: asyncio.Task | None) -> None:
    if task is not None:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


class VoiceRuntime:
    def __init__(
        self, speech: Callable[[], SpeechProvider], *, voice_id: str | None,
        vad_model_path: Path, input_device: int | str | None = None,
    ) -> None:
        self._speech = speech
        self._voice_id = voice_id
        self._vad_path = vad_model_path
        self._input_device = input_device
        self._capture: 'Microphone | None' = None
        self._ptt: asyncio.Task[str] | None = None
        self._vad: asyncio.Task | None = None
        self._playback_active = False

    @classmethod
    def from_env(
        cls, *, voice_id: str | None = None, vad_model_path: Path | str | None = None,
        input_device: int | str | None = None, select_local: Callable[[], SpeechProvider | None] | None = None,
        select_cloud: Callable[[], SpeechProvider] | None = None,
    ) -> 'VoiceRuntime':
        def env_cloud() -> SpeechProvider:
            from .dashscope import DashScopeSpeech

            return DashScopeSpeech.from_env()

        def speech() -> SpeechProvider:
            local = select_local() if select_local is not None else None
            return local if local is not None else (select_cloud or env_cloud)()

        path = vad_model_path or os.getenv('PHAINON_VAD_MODEL_PATH')
        if path is None:
            path = Path(__file__).resolve().with_name('assets') / 'silero_vad_v5.onnx'
        return cls(speech, voice_id=voice_id or os.getenv('PHAINON_VOICE_ID'),
                   vad_model_path=Path(path), input_device=input_device)

    async def _open_mic(self) -> 'Microphone':
        from .devices import Microphone

        if self._capture is not None:
            raise RuntimeError('麦克风已用于其他语音输入')
        capture = Microphone(self._input_device)
        self._capture = capture
        try:
            await capture.start()
        except BaseException:
            self._capture = None
            raise
        return capture

    async def _recognize(
        self, frames: AsyncIterator[bytes], publish: EventSink | None, speech: SpeechProvider,
    ) -> str:
        text = ''
        async with aclosing(speech.transcribe(frames)) as events:
            async for event in events:
                if publish:
                    await publish(event)
                if event.type == 'final':
                    text = event.text
        return text

    async def transcribe_recording(self, frames: AsyncIterator[bytes]) -> str:
        return await self._recognize(frames, None, self._speech())

    async def start_ptt(self, on_event: EventSink | None = None) -> None:
        speech = self._speech()
        capture = await self._open_mic()

        async def record() -> str:
            try:
                return await self._recognize(capture.chunks(), on_event, speech)
            finally:
                await capture.stop()

        self._ptt = asyncio.create_task(record(), name='voice:ptt')

    async def stop_ptt(self) -> str:
        if self._ptt is None or self._capture is None:
            raise RuntimeError('按键录音尚未开始')
        try:
            await self._capture.stop()
            return await self._ptt
        finally:
            self._ptt = None
            self._capture = None

    async def cancel_ptt(self) -> None:
        task, self._ptt = self._ptt, None
        capture, self._capture = self._capture, None
        try:
            await cancel_task(task)
        finally:
            if capture is not None:
                await capture.stop()

    def set_playback_active(self, active: bool) -> None:
        self._playback_active = active

    async def listen_vad(self, threshold: float = 0.45) -> AsyncIterator[VoiceEvent]:
        from .vad import SileroVad

        vad = SileroVad(self._vad_path)
        capture = await self._open_mic()
        try:
            async with aclosing(self._listen_segments(vad.frames(capture.chunks()), threshold)) as events:
                async for event in events:
                    yield event
        finally:
            self._capture = None
            await capture.stop()

    async def _listen_segments(
        self, samples: AsyncIterator[tuple[bytes, float]], threshold: float,
    ) -> AsyncIterator[VoiceEvent]:
        events: asyncio.Queue[VoiceEvent | None] = asyncio.Queue()

        async def detect() -> None:
            pre_roll: deque[bytes] = deque(maxlen=8)
            active: asyncio.Task[str] | None = None
            frames: asyncio.Queue[bytes | None] | None = None
            speech_frames = silence_frames = 0
            try:
                await events.put(VoiceEvent('listening'))
                async for pcm, confidence in samples:
                    if active is not None and active.done():
                        await active
                        active = frames = None
                        speech_frames = silence_frames = 0
                        await events.put(VoiceEvent('listening'))
                    if self._playback_active:
                        await cancel_task(active)
                        if active is not None:
                            await events.put(VoiceEvent('listening'))
                        active = frames = None
                        speech_frames = silence_frames = 0
                        pre_roll.clear()
                        continue
                    voiced = confidence >= threshold
                    if active is None:
                        pre_roll.append(pcm)
                        speech_frames = speech_frames + 1 if voiced else 0
                        if speech_frames < 4:
                            continue
                        frames = asyncio.Queue()
                        for pre_frame in pre_roll:
                            frames.put_nowait(pre_frame)
                        pre_roll.clear()
                        await events.put(VoiceEvent('speech_started'))
                        active = asyncio.create_task(self._recognize(pcm_frames(frames), events.put, self._speech()))
                        continue
                    # 一次只提交一句。等待转写时继续消耗输入，避免旧音频堵住声卡队列。
                    if frames is None:
                        continue
                    frames.put_nowait(pcm)
                    silence_frames = 0 if voiced else silence_frames + 1
                    if silence_frames >= 30:
                        frames.put_nowait(None)
                        frames = None
                        await events.put(VoiceEvent('speech_ended'))
            finally:
                await cancel_task(active)

        job = asyncio.create_task(detect(), name='voice:vad')
        self._vad = job
        job.add_done_callback(lambda _task: events.put_nowait(None))
        try:
            while (event := await events.get()) is not None:
                yield event
            await job
        finally:
            try:
                await cancel_task(job)
            finally:
                self._vad = None

    def require_voice_id(self, override: str | None = None) -> str:
        return self._resolve_voice_id(self._speech(), override)

    def _resolve_voice_id(self, provider: SpeechProvider, override: str | None) -> str:
        if not provider.uses_voice_id:
            return ''
        if voice_id := override or self._voice_id:
            return voice_id
        raise ValueError('请设置白厄音色 PHAINON_VOICE_ID')

    async def speak(
        self, turn: CharacterTurn | CharacterSpeech, *, voice_id: str | None = None,
    ) -> AsyncIterator[AudioChunk]:
        if isinstance(turn, CharacterTurn):
            text = turn.speech
        elif isinstance(turn, CharacterSpeech):
            text = turn.text
        else:
            raise TypeError('播放需要角色对白')
        if not VoicePolicy.audible(text):
            return
        provider = self._speech()
        async with aclosing(provider.synthesize(text, self._resolve_voice_id(provider, voice_id))) as chunks:
            async for chunk in chunks:
                yield chunk

    async def aclose(self) -> None:
        capture, self._capture = self._capture, None
        try:
            await cancel_task(self._vad)
        finally:
            try:
                await cancel_task(self._ptt)
            finally:
                self._vad = self._ptt = None
                if capture is not None:
                    await capture.stop()
