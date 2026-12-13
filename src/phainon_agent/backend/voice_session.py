import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import aclosing
from typing import TYPE_CHECKING, Any

from phainon_agent.voice import VoiceEvent, VoicePolicy, VoiceRuntime
from phainon_agent.voice.contracts import CharacterSpeech, SynthesisError, voice_diagnostic
from phainon_agent.voice.local_providers import LocalSpeech
from phainon_agent.voice.runtime import cancel_task

if TYPE_CHECKING:
    from phainon_agent.backend.desktop_preferences import DesktopPreferences
    from phainon_agent.core.orchestrator import ConversationContext
    from phainon_agent.voice.dashscope import DashScopeSpeech

Emit = Callable[['ConversationContext', str, dict[str, Any]], Awaitable[None]]
Send = Callable[['ConversationContext', str], Awaitable[Any]]


class VoiceSession:
    def __init__(
        self, *, emit: Emit, send: Send, preferences: Callable[[], 'DesktopPreferences'] | None = None,
    ) -> None:
        self._preferences = preferences
        self._emit = emit
        self._send = send
        self._runtime: VoiceRuntime | None = None
        self._cloud_client: DashScopeSpeech | None = None
        self._ptt_owner: str | None = None
        self._vad_owner: str | None = None
        self._vad_task: asyncio.Task | None = None
        self._play_owner: str | None = None
        self._play_task: asyncio.Task | None = None
        self._preview_task: asyncio.Task | None = None
        self._preview_id: str | None = None
        self._play_lock = asyncio.Lock()
        self._tts: set[str] = set()
        self._failed_speech: dict[str, tuple[str, CharacterSpeech]] = {}

    def using_conversation(self, cid: str) -> bool:
        return cid in (self._ptt_owner, self._vad_owner, self._play_owner)

    @property
    def busy(self) -> bool:
        return any((self._ptt_owner, self._vad_owner, self._play_owner, self._preview_task))

    def forget_conversation(self, cid: str) -> None:
        self._tts.discard(cid)
        self._failed_speech.pop(cid, None)

    def _local(self) -> LocalSpeech | None:
        if self._preferences is None:
            return None
        settings = self._preferences()
        if settings.voice_provider != 'local':
            return None
        return LocalSpeech(settings.sensevoice_url, settings.gpt_sovits_url,
                           settings.voice_reference_audio.strip(), settings.voice_reference_text.strip())

    def invalidate_cloud(self) -> None:
        self._cloud_client = None

    def cloud(self) -> 'DashScopeSpeech':
        if self._cloud_client is None:
            from phainon_agent.voice.dashscope import DashScopeSpeech

            settings = self._preferences() if self._preferences else None
            key = settings.dashscope_api_key if settings else None
            self._cloud_client = DashScopeSpeech.from_env(
                api_key=key.get_secret_value() if key else None,
                base_url=settings.dashscope_base_url or None if settings else None,
            )
        return self._cloud_client

    async def probe_local(self) -> None:
        if (local := self._local()) is None:
            raise ValueError('请先保存本地离线语音设置')
        await local.probe()

    def _voice(self) -> VoiceRuntime:
        if self._runtime is None:
            self._runtime = VoiceRuntime.from_env(select_local=self._local, select_cloud=self.cloud)
        return self._runtime

    async def _input(self, ctx: 'ConversationContext', state: str) -> None:
        await self._emit(ctx, 'voice.input.state', {'state': state})

    async def _event(self, ctx: 'ConversationContext', event: VoiceEvent) -> None:
        if event.type in ('partial', 'final'):
            await self._emit(ctx, f'voice.asr.{event.type}', {'text': event.text})
        else:
            await self._input(ctx, event.type)

    async def _failed(self, ctx: 'ConversationContext', phase: str, error: Exception) -> None:
        await self._emit(ctx, 'voice.failed', voice_diagnostic(phase, error))

    async def _listen(self, ctx: 'ConversationContext') -> None:
        try:
            threshold = self._preferences().vad_threshold if self._preferences else 0.45
            async with aclosing(self._voice().listen_vad(threshold)) as events:
                async for event in events:
                    await self._event(ctx, event)
                    if event.type == 'final':
                        try:
                            await self._send(ctx, event.text)
                        except Exception as error:
                            await self._failed(ctx, 'submit', error)
        except Exception as error:
            await self._failed(ctx, 'vad', error)
        finally:
            self._vad_owner = None
            await self._input(ctx, 'idle')

    async def _stop_playback(self) -> None:
        task, self._play_task = self._play_task, None
        self._play_owner = None
        await cancel_task(task)

    async def _stop_vad(self) -> None:
        task, self._vad_task = self._vad_task, None
        self._vad_owner = None
        await cancel_task(task)

    async def on_conversation_event(self, ctx: 'ConversationContext', event: str, payload: dict) -> None:
        async with self._play_lock:
            await self._on_conversation_event(ctx, event, payload)

    async def _on_conversation_event(self, ctx: 'ConversationContext', event: str, payload: dict) -> None:
        cid = ctx.conversation_id
        if event == 'user.message':
            await self._stop_preview()
            if self._play_owner == cid:
                await self._stop_playback()
        if cid not in self._tts or self._ptt_owner is not None:
            return
        speech = VoicePolicy.for_event(event, payload)
        if speech is None or not VoicePolicy.audible(speech.text):
            return
        await self._start_speech(ctx, payload['message_id'], speech)

    async def _start_speech(self, ctx: 'ConversationContext', message_id: str, speech: CharacterSpeech) -> None:
        cid = ctx.conversation_id
        await self._stop_preview()
        await self._stop_playback()
        self._failed_speech.pop(cid, None)
        self._play_owner = cid
        started = False

        async def playback_state(state: str) -> None:
            await self._emit(ctx, 'voice.playback.state', {'state': state, 'message_id': message_id})

        async def on_playing() -> None:
            nonlocal started
            await playback_state('playing')
            started = True

        async def lip_sync(energy: float) -> None:
            # 开流失败或提前取消时，清理产生的零值不能唤起新窗口的口型。
            if started:
                await self._emit(ctx, 'visual.3d.lip_sync', {'message_id': message_id, 'energy': energy})

        async def play() -> None:
            runtime = None
            try:
                from phainon_agent.voice.devices import Speaker

                runtime = self._voice()
                runtime.set_playback_active(True)
                await playback_state('synthesizing')
                voice_id = self._voice_id(ctx.character_id, ctx.timeline_id)
                await Speaker().play(
                    runtime.speak(speech, voice_id=voice_id), on_playing,
                    on_energy=lip_sync,
                )
            except Exception as error:
                self._failed_speech[cid] = (message_id, speech)
                await self._failed(ctx, 'playback', error)
            finally:
                if runtime is not None:
                    runtime.set_playback_active(False)
                self._play_owner = None
                await playback_state('idle')

        self._play_task = asyncio.create_task(play(), name='voice:playback')

    def _voice_id(self, character_id: str, timeline_id: str) -> str | None:
        return self._preferences().voice_for(character_id, timeline_id) if self._preferences else None

    async def transcribe_remote(self, frames: AsyncIterator[bytes]) -> str:
        return await self._voice().transcribe_recording(frames)

    def stream_remote(self, ctx: 'ConversationContext', text: str):
        return self._voice().speak(CharacterSpeech(text), voice_id=self._voice_id(ctx.character_id, ctx.timeline_id))

    def start_preview(self, character_id: str, timeline_id: str, playback_id: str, notify: Callable) -> None:
        from phainon_agent.voice.devices import Speaker

        async def play() -> None:
            played = False

            async def started() -> None:
                nonlocal played
                played = True
                notify('playing', None)

            try:
                async with asyncio.timeout(40):
                    await Speaker().play(self._voice().speak(
                        CharacterSpeech('这是一段音色试听。'),
                        voice_id=self._voice_id(character_id, timeline_id),
                    ), started)
            except TimeoutError as error:
                raise SynthesisError('preview', 'TTS_PREVIEW_TIMEOUT', '等待音色试听结束超时。') from error
            if not played:
                raise SynthesisError('first_audio', 'TTS_EMPTY_AUDIO', '语音服务没有返回试听音频。')

        if (self._play_lock.locked() or self._ptt_owner or self._vad_owner or self._play_owner
                or self._preview_task is not None):
            raise ValueError('正在使用语音，结束后可试听。')
        def finished(task: asyncio.Task) -> None:
            if self._preview_task is task:
                self._preview_task = None
                self._preview_id = None
            if task.cancelled():
                notify('stopped', None)
            elif (error := task.exception()) is not None:
                notify('failed', error)
            else:
                notify('completed', None)

        task = asyncio.create_task(play(), name='voice:preview')
        self._preview_task = task
        self._preview_id = playback_id
        task.add_done_callback(finished)
        notify('synthesizing', None)

    def stop_preview(self, playback_id: str | None = None) -> asyncio.Task | None:
        if playback_id is not None and playback_id != self._preview_id:
            return None
        task = self._preview_task
        if task is not None and not task.cancelling():
            task.cancel()
        return task

    async def _stop_preview(self) -> None:
        if (task := self.stop_preview()) is not None:
            await asyncio.gather(task, return_exceptions=True)

    async def dispatch(self, ctx: 'ConversationContext', method: str, params: dict) -> dict:
        cid = ctx.conversation_id
        if method == 'voice.tts.set':
            enabled = params['enabled']
            if not isinstance(enabled, bool):
                raise ValueError('enabled 需要布尔值')
            async with self._play_lock:
                if enabled:
                    self._voice().require_voice_id(self._voice_id(ctx.character_id, ctx.timeline_id))
                    self._tts.add(cid)
                else:
                    self._tts.discard(cid)
                    if self._play_owner == cid:
                        await self._stop_playback()
            return {'enabled': enabled}
        if method == 'voice.playback.retry':
            async with self._play_lock:
                failed = self._failed_speech.get(cid)
                if not failed or failed[0] != params['message_id']:
                    raise ValueError('这条对白已不在待重试列表中。')
                if self._ptt_owner or self._play_owner or self._preview_task:
                    raise ValueError('请先结束当前录音或播放。')
                await self._start_speech(ctx, *failed)
            return {'accepted': True}
        if method == 'voice.playback.stop':
            async with self._play_lock:
                if self._play_owner == cid:
                    await self._stop_playback()
            return {'state': 'idle'}
        if method == 'voice.vad.start':
            if self._ptt_owner or self._vad_owner or self._preview_task is not None:
                raise RuntimeError('麦克风已用于其他语音输入')
            self._voice()
            self._vad_owner = cid
            self._vad_task = asyncio.create_task(self._listen(ctx), name='voice:listen')
            return {'accepted': True}
        if method == 'voice.vad.stop':
            if self._vad_owner == cid:
                await self._stop_vad()
            return {'state': 'idle'}
        if method == 'voice.ptt.start':
            if self._ptt_owner or (self._vad_owner and self._vad_owner != cid):
                raise RuntimeError('麦克风已用于其他语音输入')
            self._ptt_owner = cid
            try:
                await self._stop_vad()
                async with self._play_lock:
                    await self._stop_preview()
                    await self._stop_playback()
                await self._voice().start_ptt(lambda event: self._event(ctx, event))
            except BaseException:
                self._ptt_owner = None
                raise
            await self._input(ctx, 'recording')
            return {'state': 'recording'}
        if method == 'voice.ptt.cancel':
            if self._ptt_owner == cid:
                try:
                    await self._voice().cancel_ptt()
                finally:
                    self._ptt_owner = None
                    await self._input(ctx, 'idle')
            return {'state': 'idle'}
        if method == 'voice.ptt.stop':
            if self._ptt_owner != cid:
                raise RuntimeError('当前会话没有按键录音')
            try:
                await self._input(ctx, 'transcribing')
                text = await self._voice().stop_ptt()
                if text:
                    await self._send(ctx, text)
                return {'text': text, 'submitted': bool(text)}
            finally:
                self._ptt_owner = None
                await self._input(ctx, 'idle')
        raise ValueError('未知语音方法')

    async def aclose(self) -> None:
        try:
            await self._stop_vad()
        finally:
            try:
                async with self._play_lock:
                    await self._stop_preview()
                    await self._stop_playback()
            finally:
                if self._runtime is not None:
                    await self._runtime.aclose()
