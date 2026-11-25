import asyncio
import threading
from collections.abc import AsyncIterable, AsyncIterator

import dashscope
from dashscope.audio.asr import Recognition, RecognitionCallback, RecognitionResult
from dashscope.audio.tts_v2 import AudioFormat, ResultCallback, SpeechSynthesizer

from .contracts import INPUT_RATE, AudioChunk, VoiceEvent

ASR_MODEL = 'qwen-audio-3.0-asr-flash-streaming'
TTS_MODEL = 'qwen-audio-3.0-tts-flash'
_COMPLETE = object()
_SENT = object()
_SDK_CONFIGURATION = threading.Lock()


class SpeechProviderError(RuntimeError):
    pass


class DashScopeSpeech:
    def __init__(self, api_key: str, websocket_url: str) -> None:
        if not api_key:
            raise ValueError('请设置 DASHSCOPE_API_KEY')
        self._api_key = api_key
        self._websocket_url = websocket_url

    async def transcribe(self, audio: AsyncIterable[bytes]) -> AsyncIterator[VoiceEvent]:
        stream = aiter(audio)
        first = await anext(stream, None)
        if first is None:
            return
        loop = asyncio.get_running_loop()
        events = asyncio.Queue()

        def publish(value):
            loop.call_soon_threadsafe(events.put_nowait, value)

        class Callback(RecognitionCallback):
            def on_event(self, result: RecognitionResult) -> None:
                sentence = result.get_sentence()
                if sentence is not None:
                    publish(sentence)

            def on_complete(self) -> None:
                publish(_COMPLETE)

            def on_error(self, result: RecognitionResult) -> None:
                publish(SpeechProviderError(str(result.message)))

        recognition = Recognition(
            model=ASR_MODEL, format='pcm', sample_rate=INPUT_RATE, callback=Callback(),
            api_key=self._api_key, base_address=self._websocket_url,
        )
        recognition.start()

        async def transfer() -> None:
            try:
                recognition.send_audio_frame(first)
                async for frame in stream:
                    recognition.send_audio_frame(frame)
            finally:
                # stop 会等待 SDK 接收线程完成，放在线程池执行。
                await asyncio.to_thread(recognition.stop)

        sender = asyncio.create_task(transfer())
        sender.add_done_callback(lambda _task: events.put_nowait(_SENT))
        sentences: dict[int, str] = {}
        text = ''
        sent = complete = False
        try:
            while not (sent and complete):
                async with asyncio.timeout(5 if sent else None):
                    event = await events.get()
                if isinstance(event, Exception):
                    raise event
                if event is _SENT:
                    sent = True
                    await sender
                elif event is _COMPLETE:
                    complete = True
                else:
                    sentences[event['begin_time']] = event['text']
                    partial = ''.join(sentences[key] for key in sorted(sentences)).strip()
                    if partial and partial != text:
                        text = partial
                        yield VoiceEvent('partial', text)
            if text:
                yield VoiceEvent('final', text)
        finally:
            if not sender.done():
                sender.cancel()
            # 取消期间 SDK 可能已经报告故障；主循环保留那个原始故障。
            await asyncio.gather(sender, return_exceptions=True)

    async def synthesize(self, text: str, voice_id: str) -> AsyncIterator[AudioChunk]:
        loop = asyncio.get_running_loop()
        events = asyncio.Queue()
        closed = threading.Event()
        finished = threading.Event()

        def publish(value):
            if not closed.is_set():
                loop.call_soon_threadsafe(events.put_nowait, value)

        class Callback(ResultCallback):
            def on_data(self, data) -> None:
                publish(bytes(data))

            def on_complete(self) -> None:
                publish(_COMPLETE)
                finished.set()

            def on_error(self, message: str) -> None:
                publish(SpeechProviderError(message))
                finished.set()

        def run() -> None:
            try:
                # 当前 SDK 在 TTS 构造时读取进程级 API key；只在构造期间设置。
                with _SDK_CONFIGURATION:
                    previous = dashscope.api_key
                    dashscope.api_key = self._api_key
                    try:
                        sdk = SpeechSynthesizer(
                            model=TTS_MODEL, voice=voice_id, format=AudioFormat.PCM_24000HZ_MONO_16BIT,
                            callback=Callback(), url=self._websocket_url,
                        )
                    finally:
                        dashscope.api_key = previous
                sdk.streaming_call(text)
                if not finished.is_set() and not closed.is_set():
                    sdk.async_streaming_complete(complete_timeout_millis=20_000)
                while not finished.wait(0.02):
                    if closed.is_set():
                        sdk.streaming_cancel()
                        return
            except Exception as error:
                publish(error)

        synthesis = asyncio.create_task(asyncio.to_thread(run))
        try:
            while True:
                async with asyncio.timeout(15):
                    event = await events.get()
                if event is _COMPLETE:
                    return
                if isinstance(event, Exception):
                    raise event
                if event:
                    yield AudioChunk(event)
        finally:
            closed.set()
            await asyncio.wait({synthesis}, timeout=0.5)
