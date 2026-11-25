import asyncio
from collections.abc import Awaitable, Callable
from contextlib import aclosing
from typing import TYPE_CHECKING, Any

from phainon_agent.voice import VoiceEvent, VoicePolicy, VoiceRuntime
from phainon_agent.voice.runtime import cancel_task

if TYPE_CHECKING:
    from phainon_agent.core.orchestrator import ConversationContext

Emit = Callable[['ConversationContext', str, dict[str, Any]], Awaitable[None]]
Send = Callable[['ConversationContext', str, str], Awaitable[Any]]


class VoiceSession:
    def __init__(self, *, emit: Emit, send: Send) -> None:
        self._emit = emit
        self._send = send
        self._runtime: VoiceRuntime | None = None
        self._ptt_owner: str | None = None
        self._vad_owner: str | None = None
        self._vad_task: asyncio.Task | None = None
        self._play_owner: str | None = None
        self._play_task: asyncio.Task | None = None
        self._play_lock = asyncio.Lock()
        self._tts: set[str] = set()

    def _voice(self) -> VoiceRuntime:
        if self._runtime is None:
            self._runtime = VoiceRuntime.from_env()
        return self._runtime

    async def _input(self, ctx: 'ConversationContext', state: str) -> None:
        await self._emit(ctx, 'voice.input.state', {'state': state})

    async def _event(self, ctx: 'ConversationContext', event: VoiceEvent) -> None:
        if event.type in ('partial', 'final'):
            await self._emit(ctx, f'voice.asr.{event.type}', {'text': event.text})
        else:
            await self._input(ctx, event.type)

    async def _failed(self, ctx: 'ConversationContext', phase: str, error: Exception) -> None:
        await self._emit(ctx, 'voice.failed', {
            'phase': phase, 'code': type(error).__name__, 'message': str(error),
        })

    async def _listen(self, ctx: 'ConversationContext', mode: str) -> None:
        try:
            async with aclosing(self._voice().listen_vad()) as events:
                async for event in events:
                    await self._event(ctx, event)
                    if event.type == 'final':
                        try:
                            await self._send(ctx, event.text, mode)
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
        if event == 'user.message' and self._play_owner == cid:
            await self._stop_playback()
        if cid not in self._tts or self._ptt_owner is not None:
            return
        speech = VoicePolicy.for_event(event, payload)
        if speech is None or not VoicePolicy.audible(speech.text):
            return
        await self._stop_playback()
        self._play_owner = cid
        message_id = payload['message_id']

        async def playback_state(state: str) -> None:
            await self._emit(ctx, 'voice.playback.state', {'state': state, 'message_id': message_id})

        async def play() -> None:
            runtime = None
            try:
                from phainon_agent.voice.devices import Speaker

                runtime = self._voice()
                runtime.set_playback_active(True)
                await playback_state('synthesizing')
                await Speaker().play(runtime.speak(speech), lambda: playback_state('playing'))
            except Exception as error:
                await self._failed(ctx, 'playback', error)
            finally:
                if runtime is not None:
                    runtime.set_playback_active(False)
                self._play_owner = None
                await playback_state('idle')

        self._play_task = asyncio.create_task(play(), name='voice:playback')

    @staticmethod
    def _mode(params: dict) -> str:
        mode = params.get('mode', 'chat')
        if mode not in ('chat', 'collab'):
            raise ValueError('语音输入需要 chat 或 collab 模式')
        return mode

    async def dispatch(self, ctx: 'ConversationContext', method: str, params: dict) -> dict:
        cid = ctx.conversation_id
        if method == 'voice.tts.set':
            enabled = params['enabled']
            if not isinstance(enabled, bool):
                raise ValueError('enabled 需要布尔值')
            async with self._play_lock:
                if enabled:
                    self._voice().require_voice_id()
                    self._tts.add(cid)
                else:
                    self._tts.discard(cid)
                    if self._play_owner == cid:
                        await self._stop_playback()
            return {'enabled': enabled}
        if method == 'voice.playback.stop':
            async with self._play_lock:
                if self._play_owner == cid:
                    await self._stop_playback()
            return {'state': 'idle'}
        if method == 'voice.vad.start':
            mode = self._mode(params)
            if self._ptt_owner or self._vad_owner:
                raise RuntimeError('麦克风已用于其他语音输入')
            self._voice()
            self._vad_owner = cid
            self._vad_task = asyncio.create_task(self._listen(ctx, mode), name='voice:listen')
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
            mode = self._mode(params)
            if self._ptt_owner != cid:
                raise RuntimeError('当前会话没有按键录音')
            try:
                await self._input(ctx, 'transcribing')
                text = await self._voice().stop_ptt()
                if text:
                    await self._send(ctx, text, mode)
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
                    await self._stop_playback()
            finally:
                if self._runtime is not None:
                    await self._runtime.aclose()
