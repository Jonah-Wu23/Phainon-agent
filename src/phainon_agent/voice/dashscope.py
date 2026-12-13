import asyncio
import errno
import os
import re
import socket
from collections.abc import AsyncIterable, AsyncIterator
from contextlib import aclosing
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from .asr import transcribe
from .contracts import OUTPUT_RATE, AudioChunk, SynthesisError, VoiceEvent
from .enrollment import TTS_MODEL, enroll_voice, probe_workspace

if TYPE_CHECKING:
    from dashscope.resources.audio.tts import SynthesisSession

_END = object()
_TTS_TIMEOUT = 15
_TRANSIENT_SOCKET_ERRORS = {
    errno.ECONNABORTED, errno.ECONNREFUSED, errno.ECONNRESET, errno.EHOSTUNREACH,
    errno.ENETUNREACH, errno.EPIPE, errno.ETIMEDOUT,
}
_DNS_LABEL = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
_WORKSPACE_HOST = re.compile(rf'({_DNS_LABEL})\.({_DNS_LABEL})\.maas\.aliyuncs\.com')
_INVALID_URL = '百炼服务地址须为包含工作空间和地域的 HTTPS 地址'


@dataclass(frozen=True, slots=True)
class DashScopeEndpoint:
    base_url: str
    workspace: str
    region: str

    @property
    def asr_url(self) -> str:
        return f'wss://{self.base_url.removeprefix("https://")}/api-ws/v1/inference'

    @property
    def customization_url(self) -> str:
        return f'{self.base_url}/api/v1/services/audio/tts/customization'


def parse_dashscope_base_url(value: str) -> DashScopeEndpoint:
    if any(c.isspace() or ord(c) < 32 for c in value) or '?' in value or '#' in value:
        raise ValueError(_INVALID_URL)
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        raise ValueError(_INVALID_URL) from None
    host = parsed.hostname or ''
    match = _WORKSPACE_HOST.fullmatch(host)
    if (parsed.scheme != 'https' or parsed.username is not None or port not in (None, 443)
            or parsed.path not in ('', '/', '/api/v1', '/api/v1/') or match is None):
        raise ValueError(_INVALID_URL)
    workspace, region = match.groups()
    return DashScopeEndpoint(f'https://{host}', workspace, region)


def resolve_dashscope_endpoint(base_url: str | None = None) -> DashScopeEndpoint:
    if base_url is not None:
        return parse_dashscope_base_url(base_url)

    workspace = os.getenv('DASHSCOPE_WORKSPACE') or os.getenv('DASHSCOPE_WORKSPACE_ID') or os.getenv('WorkspaceId')
    base_url = os.getenv('DASHSCOPE_BASE_URL')
    if not base_url and (host := os.getenv('PHAINON_DASHSCOPE_HOST')):
        base_url = f'https://{host}'
    if base_url:
        endpoint = parse_dashscope_base_url(base_url)
        if workspace and workspace != endpoint.workspace:
            raise ValueError('百炼工作空间与 DASHSCOPE_BASE_URL 中的工作空间不匹配')
        return endpoint
    if not workspace:
        raise ValueError('请设置 DASHSCOPE_WORKSPACE 或含工作空间的 DASHSCOPE_BASE_URL')
    region = os.getenv('DASHSCOPE_REGION') or 'cn-beijing'
    return parse_dashscope_base_url(f'https://{workspace}.{region}.maas.aliyuncs.com')


class DashScopeSpeech:
    uses_voice_id = True

    def __init__(self, api_key: str, *, base_url: str | None = None) -> None:
        if not api_key:
            raise ValueError('请设置 DASHSCOPE_API_KEY')
        self._endpoint = resolve_dashscope_endpoint(base_url)
        self._asr_url = self._endpoint.asr_url
        self._api_key = api_key
        self._cleanup: set[asyncio.Task] = set()

    @classmethod
    def from_env(
        cls, *, api_key: str | None = None, base_url: str | None = None,
    ) -> 'DashScopeSpeech':
        return cls(os.getenv('DASHSCOPE_API_KEY', '') if api_key is None else api_key, base_url=base_url)

    @cached_property
    def _client(self):
        import dashscope

        endpoint = self._endpoint
        return dashscope.Client(
            api_key=self._api_key, workspace=endpoint.workspace, region=endpoint.region,
            base_url=endpoint.base_url, timeout=15,
        )

    async def probe(self) -> None:
        await probe_workspace(self._endpoint.customization_url, self._api_key, self._endpoint.workspace)

    async def enroll(self, path: Path) -> str:
        return await enroll_voice(
            path, self._endpoint.customization_url, self._api_key, self._endpoint.workspace,
        )

    def transcribe(self, audio: AsyncIterable[bytes]) -> AsyncIterator[VoiceEvent]:
        return transcribe(audio, self._asr_url, self._api_key)

    async def synthesize(self, text: str, voice_id: str) -> AsyncIterator[AudioChunk]:
        for attempt in range(2):
            sent_audio = False
            try:
                async with aclosing(self._synthesize_once(text, voice_id)) as audio:
                    async for chunk in audio:
                        sent_audio = True
                        yield chunk
                return
            except SynthesisError as error:
                if attempt or sent_audio or not _transient_failure(error.__cause__):
                    raise
                await asyncio.sleep(0.25)

    def _start_tts(self, voice_id: str) -> 'SynthesisSession':
        return self._client.audio.tts.connect(
            model=TTS_MODEL, voice=voice_id, format='pcm', sample_rate=OUTPUT_RATE,
            parameters={'enable_markdown_filter': True}, timeout=_TTS_TIMEOUT,
        ).start()

    async def _synthesize_once(self, text: str, voice_id: str) -> AsyncIterator[AudioChunk]:
        stage = 'connect'
        session = None
        startup = asyncio.create_task(asyncio.to_thread(self._start_tts, voice_id))
        interrupted = False
        failure = None
        try:
            async with asyncio.timeout(_TTS_TIMEOUT):
                session = await asyncio.shield(startup)
                stage = 'send_text'
                await asyncio.to_thread(session.send_text, text)
                await asyncio.to_thread(session.stop)
                stage = 'first_audio'
                chunks = session.audio_chunks()
                chunk = await asyncio.to_thread(_next_audio, chunks)
            if chunk is _END:
                raise SynthesisError(stage, 'TTS_EMPTY_AUDIO', '百炼语音合成未返回音频。')
            stage = 'stream_audio'
            while chunk is not _END:
                yield AudioChunk(chunk)
                async with asyncio.timeout(_TTS_TIMEOUT):
                    chunk = await asyncio.to_thread(_next_audio, chunks)
        except (asyncio.CancelledError, GeneratorExit) as error:
            task = asyncio.current_task()
            interrupted = isinstance(error, asyncio.CancelledError) or bool(task and task.cancelling())
            failure = error
            raise
        except Exception as error:
            failure = error
            if isinstance(error, SynthesisError):
                raise
            raise _tts_error(stage, error) from error
        finally:
            if interrupted or (session is None and isinstance(failure, TimeoutError)):
                cleanup = asyncio.create_task(_close_after_start(startup, interrupted, failure),
                                              name='voice:dashscope-close')
                self._cleanup.add(cleanup)
                cleanup.add_done_callback(self._cleanup.discard)
            elif session is not None:
                await asyncio.to_thread(_close_session, session, False, failure)


def _transient_failure(error: BaseException | None) -> bool:
    if isinstance(error, TimeoutError):
        return True
    if error is None or isinstance(error, ImportError):
        return False
    from dashscope.errors import APIConnectionError
    from websocket import WebSocketConnectionClosedException

    return (isinstance(error, (APIConnectionError, WebSocketConnectionClosedException))
            or (isinstance(error, OSError) and error.errno in _TRANSIENT_SOCKET_ERRORS)
            or (isinstance(error, socket.gaierror) and error.errno == socket.EAI_AGAIN))


def _tts_error(stage: str, error: Exception) -> SynthesisError:
    if isinstance(error, TimeoutError):
        return SynthesisError(stage, 'TTS_TIMEOUT', '等待百炼语音合成超时。')
    if not isinstance(error, ImportError):
        from dashscope.errors import DashScopeError
        from websocket import WebSocketBadStatusException

        if isinstance(error, DashScopeError):
            return SynthesisError(stage, error.code or type(error).__name__, error.message,
                                  request_id=error.request_id)
        if isinstance(error, WebSocketBadStatusException):
            status = error.status_code
            return SynthesisError(stage, f'HTTP_{status}', f'百炼语音连接返回 HTTP {status}。')
    return SynthesisError(stage, type(error).__name__, str(error) or type(error).__name__)


def _next_audio(chunks):
    return next((chunk for chunk in chunks if chunk), _END)


async def _close_after_start(
    startup: asyncio.Task, interrupted: bool, failure: BaseException | None,
) -> None:
    try:
        session = await asyncio.shield(startup)
    except Exception:
        # 主调用已报告超时或已被用户打断。SDK 会关闭启动失败的会话。
        return
    else:
        await asyncio.to_thread(_close_session, session, interrupted, failure)


def _close_session(session: 'SynthesisSession', cancel: bool, failure: BaseException | None) -> None:
    try:
        try:
            if cancel and not session.session.finished:
                session.cancel()
        finally:
            session.close()
    except Exception as error:
        if failure is None:
            raise
        failure.add_note(f'百炼 TTS 清理出错（{type(error).__name__}）')
