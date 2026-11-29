import asyncio
import os
from collections import deque
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import aclosing, suppress
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from phainon_agent.core.dialogue import CharacterTurn

from .contracts import AudioChunk, CharacterSpeech, VoiceEvent, VoicePolicy

if TYPE_CHECKING:
    from .dashscope import DashScopeSpeech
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
        self, speech: 'DashScopeSpeech', *, voice_id: str | None,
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
        input_device: int | str | None = None,
    ) -> 'VoiceRuntime':
        from .dashscope import DashScopeSpeech

        if (os.getenv('PHAINON_VOICE_BACKEND') or 'dashscope') != 'dashscope':
            raise ValueError('当前语音主链路需要 PHAINON_VOICE_BACKEND=dashscope')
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
        speech = DashScopeSpeech(os.getenv('DASHSCOPE_API_KEY') or '', workspace=workspace,
                                region=os.getenv('DASHSCOPE_REGION') or 'cn-beijing', base_url=base_url)
        path = vad_model_path or os.getenv('PHAINON_VAD_MODEL_PATH')
        if path is None:
            path = Path(__file__).resolve().with_name('assets') / 'silero_vad_v5.onnx'
        return cls(
            speech, voice_id=voice_id or os.getenv('PHAINON_VOICE_ID'),
            vad_model_path=Path(path), input_device=input_device,
        )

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

    async def _recognize(self, frames: AsyncIterator[bytes], publish: EventSink | None) -> str:
        text = ''
        async with aclosing(self._speech.transcribe(frames)) as events:
            async for event in events:
                if publish:
                    await publish(event)
                if event.type == 'final':
                    text = event.text
        return text

    async def start_ptt(self, on_event: EventSink | None = None) -> None:
        capture = await self._open_mic()

        async def record() -> str:
            try:
                return await self._recognize(capture.chunks(), on_event)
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
        events: asyncio.Queue[VoiceEvent | None] = asyncio.Queue()

        async def detect() -> None:
            pre_roll: deque[bytes] = deque(maxlen=8)
            active: asyncio.Task[str] | None = None
            frames: asyncio.Queue[bytes | None] | None = None
            speech_frames = silence_frames = 0
            try:
                await events.put(VoiceEvent('listening'))
                async for pcm, confidence in vad.frames(capture.chunks()):
                    if active is not None and active.done():
                        await active
                    if self._playback_active:
                        await cancel_task(active)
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
                        active = asyncio.create_task(self._recognize(pcm_frames(frames), events.put))
                        continue
                    assert frames is not None
                    frames.put_nowait(pcm)
                    silence_frames = 0 if voiced else silence_frames + 1
                    if silence_frames >= 30:
                        frames.put_nowait(None)
                        await events.put(VoiceEvent('speech_ended'))
                        await active
                        active = frames = None
                        speech_frames = silence_frames = 0
                        await events.put(VoiceEvent('listening'))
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
                self._capture = None
                await capture.stop()

    def require_voice_id(self, override: str | None = None) -> str:
        if override:
            return override
        if not self._voice_id:
            raise ValueError('请设置白厄音色 PHAINON_VOICE_ID')
        return self._voice_id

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
        async with aclosing(self._speech.synthesize(text, self.require_voice_id(voice_id))) as chunks:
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
