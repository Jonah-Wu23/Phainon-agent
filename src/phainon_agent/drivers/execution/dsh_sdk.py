import asyncio
import json
import re
from collections import deque
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from contextlib import aclosing
from dataclasses import asdict, dataclass, field
from functools import cache
from importlib.resources import files
from pathlib import Path
from typing import Any, Protocol
from uuid import UUID, uuid4

from runtimes.dsh import desktop_sdk_launch

from phainon_agent.core.execution import (
    ApprovalOutcome,
    DriverCapabilities,
    EngineEventType,
    EngineSessionRef,
    ExecutionDriver,
    ModelSelection,
    NormalizedEngineEvent,
    PermissionPreset,
    PermissionState,
    ProjectRef,
    ProviderModelInfo,
    TaskAmendment,
    TaskRequest,
    WorkspaceToolReplay,
)

JsonObject = dict[str, Any]
RpcId = int | str
_FRAME_LIMIT = 32 * 1024 * 1024
_APPROVAL_OUTCOMES = ("allowed-once", "rejected", "cancelled")
_PERMISSIONS: dict[PermissionPreset, PermissionState] = {
    "read-only": PermissionState("read-only", "read-only", "ask"),
    "workspace-write": PermissionState("workspace-write", "workspace-write", "ask"),
    "danger-full-access": PermissionState("danger-full-access", "danger-full-access", "never"),
    "auto": PermissionState("auto", "danger-full-access", "ask"),
}
_TOOL_CATEGORIES = {
    "read": "read", "read_image": "read",
    "write": "write", "edit": "write", "apply_patch": "write",
    "bash": "shell", "pwsh": "shell",
    "grep": "search", "glob": "search",
    "web_fetch": "web", "web_search": "web",
}
_DIAGNOSTIC_PREFIX = b"PHAINON_DSH_DIAGNOSTIC "
_DIAGNOSTIC_CODES = {
    "version-check": {"package-missing", "version-mismatch"},
    "profile-init": {"profile-unavailable"},
    "runtime-boot": {"boot-failed"},
    "model-catalog": {"catalog-failed"},
}
_PUBLIC_VERSION = re.compile(r"\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:alpha|beta|rc)\.\d{1,5})?", re.ASCII)
_SHELL_EXIT = re.compile(r"\n\[exit code: (\d+)\]\Z", re.ASCII)
_REPLAY_STARTED = "plugin:phainon-sdk-control/tool-replay-started"
_REPLAY_COMPLETED = "plugin:phainon-sdk-control/tool-replay-completed"
_WINDOWS_ACL_STEPS = {
    "workspace and temp directory resolution", "workspace grant",
    "private temp directory creation", "temp grant materialization",
}
_ANSI_STYLE = re.compile(rb"\x1b\[[\d;]*m")
_NODE_IMPORT = re.compile(
    rb"^(Error(?: \[(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND)\])?: Cannot find (?:module|package) )"
    rb"'([^'\r\n]+)'(?=$| imported from )"
)
_NODE_REASON = re.compile(
    rb"^(Error: (?:connect (?:ECONNREFUSED|ECONNRESET|ETIMEDOUT)|"
    rb"EACCES: permission denied|EPERM: operation not permitted|ENOENT: no such file or directory|"
    rb"ENOTDIR: not a directory|EEXIST: file already exists))(?=$|[, :])"
)
_STDERR_LABELS = re.compile(
    rb"\b(?:WARN|ERROR|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_PACKAGE_PATH_NOT_EXPORTED|"
    rb"EACCES|EPERM|ENOENT|ENOTDIR|EEXIST|EADDRINUSE|ECONNREFUSED|ECONNRESET|ETIMEDOUT|"
    rb"SyntaxError|TypeError|ReferenceError)\b"
)
_AUTH_CONTEXT = re.compile(
    rb"(?<![a-z0-9])(?:authorization|bearer|cookies?|oauth|tokens?|credentials?|"
    rb"passw(?:or)?d|secrets?|api[-_ ]?key|private[-_ ]?key)(?![a-z0-9])", re.I,
)
_CONFIG_CONTEXT = re.compile(rb"(?:\bconfig(?:uration)?\b|\.env\b|\bprofile\b)", re.I)
_PATH_CONTEXT = re.compile(rb"(?:[A-Za-z]:[\\/]|file://|\\\\|^(?:at |Require stack:|[- ]+/))")
_SECRET_ENV_NAME = re.compile(r"TOKEN|SECRET|AUTH|KEY|CREDENTIAL|PASSWORD|PASSWD|COOKIE|SESSION", re.I)
_PEM_START = re.compile(rb"^-----BEGIN (?:[A-Z0-9]+ )*(?:PRIVATE KEY|CERTIFICATE)-----$")
_PEM_END = re.compile(rb"^-----END (?:[A-Z0-9]+ )*(?:PRIVATE KEY|CERTIFICATE)-----$")


def _sandbox_diagnostic(
    ok: bool,
    category: str | None,
    error_code: str | None,
    content: list[JsonObject],
    error: Any = None,
) -> JsonObject | None:
    if ok or category != "shell" or error_code != "SANDBOX_PREPARATION_FAILED":
        return None
    prefix = "sandbox-local: windows-acl "
    sources = [_text(content)]
    if isinstance(error, dict):
        sources.extend(error[key] for key in ("reason", "message") if isinstance(error.get(key), str))
    for source in sources:
        text = source.removeprefix("Error: ")
        if not text.startswith(prefix):
            continue
        step, _, detail = text[len(prefix):].partition(" failed")
        if (step in _WINDOWS_ACL_STEPS and
                detail.startswith((": ", " and its cleanup also failed: "))):
            return {
                "code": ("workspace_permission_required" if step == "workspace grant"
                         else "sandbox_preparation_failed"),
                "native_code": error_code,
                "windows_acl_step": step,
            }
    return None


class SdkLauncher(Protocol):
    def __call__(self, *, list_models: bool) -> tuple[Sequence[str], Mapping[str, str]]: ...


class DshSdkError(RuntimeError):
    code = "DSH_SDK_ERROR"

    def details(self) -> JsonObject:
        return {"message": str(self)}


class DshProtocolError(DshSdkError):
    code = "DSH_PROTOCOL_ERROR"


class DshRpcError(DshSdkError):
    code = "DSH_RPC_ERROR"

    def __init__(self, method: str, rpc_error: JsonObject) -> None:
        self.method = method
        self.rpc_error = rpc_error
        super().__init__(f"{method}: {rpc_error['message']}")

    def details(self) -> JsonObject:
        return {"method": self.method, **self.rpc_error}


class DshProcessError(DshSdkError):
    code = "DSH_PROCESS_ERROR"

    def __init__(self, message: str, returncode: int | None, stderr: tuple[str, ...]) -> None:
        super().__init__(message)
        self.returncode = returncode
        self.stderr = stderr

    def details(self) -> JsonObject:
        return {**super().details(), "returncode": self.returncode, "stderr": list(self.stderr)}


def _object(value: Any, context: str) -> JsonObject:
    if not isinstance(value, dict):
        raise DshProtocolError(f"{context} 必须为 JSON 对象")
    return value


def _str(obj: JsonObject, key: str) -> str:
    value = obj.get(key)
    if not isinstance(value, str):
        raise DshProtocolError(f"DSH 字段 {key} 必须为字符串")
    return value


def _text(content: list[JsonObject]) -> str:
    return "".join(_str(block, "text") for block in content if block.get("type") == "text")


def _text_params(session_id: str, text: str) -> JsonObject:
    return {"sessionId": session_id, "contentBlocks": [{"type": "text", "text": text}]}


def _permission(preset: str) -> PermissionState:
    for state in _PERMISSIONS.values():
        if state.preset == preset:
            return state
    raise DshProtocolError(f"DSH 返回了契约之外的权限预设：{preset}")


@cache
def _public_packages() -> frozenset[str]:
    manifest = json.loads(files("runtimes.dsh").joinpath("manifest.json").read_text("utf-8"))
    return frozenset((*manifest["packages"], *manifest.get("minimumPackages", {}),
                      "@deepseek-ai/dsh-app-boot"))


def _structured_diagnostic(line: bytes, public: Callable[[str], bool]) -> str | None:
    try:
        entry = json.loads(line[len(_DIAGNOSTIC_PREFIX):])
    except (ValueError, UnicodeError):
        return None
    if not isinstance(entry, dict):
        return None
    phase, code = entry.get("phase"), entry.get("code")
    if not isinstance(phase, str) or not isinstance(code, str):
        return None
    if code not in _DIAGNOSTIC_CODES.get(phase, ()):
        return None
    safe = [f"phase={phase}", f"code={code}"]
    package = entry.get("package")
    if isinstance(package, str) and package in _public_packages() and public(package):
        safe.append(f"package={package}")
        for key in ("expected", "actual"):
            version = entry.get(key)
            if isinstance(version, str) and _PUBLIC_VERSION.fullmatch(version) and public(version):
                safe.append(f"{key}={version}")
    return " ".join(safe)


class _StderrRing:
    def __init__(self, env: Mapping[str, str]) -> None:
        self._structured: deque[str] = deque(maxlen=8)
        self._ordinary: deque[str] = deque(maxlen=24)
        self._inside_pem = False
        self._env_fragments = frozenset(
            fragment.strip()
            for name, value in env.items()
            if _SECRET_ENV_NAME.search(name)
            for fragment in value.splitlines()
            if fragment.strip()
        )

    def snapshot(self) -> tuple[str, ...]:
        return (*self._structured, *self._ordinary)

    def _public(self, value: str) -> bool:
        return not any(fragment in value or value in fragment for fragment in self._env_fragments)

    def _project(self, line: bytes, complete: bool) -> str:
        if complete and (match := _NODE_IMPORT.match(line)):
            target = match[2].decode("ascii", errors="replace")
            if target.removesuffix("/package.json") not in _public_packages() or not self._public(target):
                target = "[模块标识已保护]"
            detail = f"{match[1].decode('ascii')}'{target}'"
            return f"{detail} [导入位置已保护]" if match.end() < len(line) else detail
        if complete and line == b"SyntaxError: Unexpected end of JSON input":
            return "SyntaxError: Unexpected end of JSON input"
        if match := _NODE_REASON.match(line):
            detail = match[1].decode("ascii")
            if not complete or match.end() < len(line):
                return f"{detail} [上下文已保护]"
            return detail
        if _AUTH_CONTEXT.search(line):
            return "stderr: 身份验证上下文已保护"
        if _CONFIG_CONTEXT.search(line):
            return "stderr: 配置上下文已保护"
        if _PATH_CONTEXT.search(line):
            return "stderr: 路径或调用位置已保护"
        labels = sorted({label.decode("ascii") for label in _STDERR_LABELS.findall(line)})
        if labels:
            return f"stderr: {', '.join(labels)}"
        return "stderr: 详细内容已保护"

    def _record(self, prefix: bytes, size: int) -> None:
        line = _ANSI_STYLE.sub(b"", prefix).strip()
        complete = size == len(prefix)
        if complete and _PEM_START.fullmatch(line):
            self._inside_pem = True
            self._append("[REDACTED PEM BLOCK]")
            return
        if self._inside_pem:
            if complete and _PEM_END.fullmatch(line):
                self._inside_pem = False
            return
        if complete and line.startswith(_DIAGNOSTIC_PREFIX):
            if diagnostic := _structured_diagnostic(line, self._public):
                self._structured.append(diagnostic)
                return
        if line:
            # stderr 只持久保留公开错误格式；其他内容转为诊断类别。
            self._append(self._project(line, complete))

    def _append(self, detail: str) -> None:
        if not self._ordinary or self._ordinary[-1] != detail:
            self._ordinary.append(detail)

    async def drain(self, stream: asyncio.StreamReader) -> None:
        prefix = b""
        size = 0
        while chunk := await stream.read(4096):
            *lines, remainder = chunk.split(b"\n")
            for line in lines:
                self._record(prefix + line[: 512 - len(prefix)], size + len(line))
                prefix, size = b"", 0
            prefix += remainder[: 512 - len(prefix)]
            size += len(remainder)
        if size:
            self._record(prefix, size)


async def _spawn(
    argv: Sequence[str], env: Mapping[str, str], *, cwd: Path | None = None,
) -> asyncio.subprocess.Process:
    return await asyncio.create_subprocess_exec(
        *argv, env=env, cwd=cwd, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE, limit=_FRAME_LIMIT,
    )


async def _stop_process(process: asyncio.subprocess.Process, timeout: float) -> None:
    if process.stdin is not None:
        process.stdin.close()
    try:
        await asyncio.wait_for(process.wait(), timeout)
        return
    except TimeoutError:
        if process.returncode is None:
            try:
                process.terminate()
            except ProcessLookupError:
                pass
    try:
        await asyncio.wait_for(process.wait(), timeout)
    except TimeoutError:
        if process.returncode is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
        await asyncio.wait_for(process.wait(), timeout)


class _Rpc:
    def __init__(
        self,
        process: asyncio.subprocess.Process,
        consume: Callable[[str, JsonObject, RpcId | None], JsonObject | None],
        request_timeout: float,
        env: Mapping[str, str],
    ) -> None:
        self.process = process
        self.consume = consume
        self.request_timeout = request_timeout
        self.stdin = process.stdin
        assert self.stdin is not None and process.stdout is not None and process.stderr is not None
        self.ring = _StderrRing(env)
        self._pending: dict[int, tuple[str, asyncio.Future[Any]]] = {}
        self._next_id = 0
        self._write_lock = asyncio.Lock()
        self._failure: DshSdkError | None = None
        self._closing = False
        self._stderr = asyncio.create_task(self.ring.drain(process.stderr))
        self._reader = asyncio.create_task(self._read(process.stdout))

    def process_error(self, message: str) -> DshProcessError:
        return DshProcessError(message, self.process.returncode, self.ring.snapshot())

    def _fail(self, error: DshSdkError) -> None:
        if self._failure is None:
            self._failure = error
        for _, future in self._pending.values():
            if not future.done():
                future.set_exception(self._failure)

    async def _send(self, message: JsonObject) -> None:
        if self._failure is not None:
            raise self._failure
        frame = json.dumps({"jsonrpc": "2.0", **message}, ensure_ascii=False).encode() + b"\n"
        async with self._write_lock:
            try:
                self.stdin.write(frame)
                await self.stdin.drain()
            except (OSError, RuntimeError) as cause:
                error = self.process_error("DSH SDK 输入通道已关闭")
                self._fail(error)
                raise error from cause

    async def call(
        self, method: str, params: JsonObject | None = None, *, wait: bool = False,
    ) -> Any:
        self._next_id += 1
        rpc_id = self._next_id
        future: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        message: JsonObject = {"id": rpc_id, "method": method}
        if params is not None:
            message["params"] = params
        self._pending[rpc_id] = (method, future)
        try:
            async with asyncio.timeout(None if wait else self.request_timeout):
                await self._send(message)
                return await future
        except TimeoutError as cause:
            raise self.process_error(f"DSH SDK 请求超时：{method}") from cause
        finally:
            self._pending.pop(rpc_id, None)
            if future.done() and not future.cancelled():
                future.exception()

    async def answer(self, rpc_id: RpcId, outcome: ApprovalOutcome) -> None:
        async with asyncio.timeout(self.request_timeout):
            await self._send({"id": rpc_id, "result": {"outcome": outcome}})

    async def _receive(self, frame: JsonObject) -> None:
        if frame.get("jsonrpc") != "2.0":
            raise DshProtocolError("DSH SDK 消息缺少 JSON-RPC 2.0 版本")
        rpc_id = frame.get("id")
        if rpc_id is not None and type(rpc_id) not in (str, int):
            raise DshProtocolError("DSH SDK 消息 ID 类型无效")
        if "method" in frame:
            response = self.consume(
                _str(frame, "method"), _object(frame.get("params", {}), "params"), rpc_id,
            )
            if response is not None:
                await self._send({"id": rpc_id, **response})
            return
        if type(rpc_id) is not int or rpc_id not in self._pending:
            return
        method, future = self._pending[rpc_id]
        if future.done():
            return
        if "error" in frame and "result" not in frame:
            error = _object(frame["error"], "error")
            _str(error, "message")
            future.set_exception(DshRpcError(method, error))
        elif "result" in frame and "error" not in frame:
            future.set_result(frame["result"])
        else:
            raise DshProtocolError(f"DSH SDK 响应缺少唯一的 result 或 error：{method}")

    async def _read(self, stream: asyncio.StreamReader) -> None:
        try:
            while line := await stream.readline():
                if line.strip():
                    await self._receive(_object(json.loads(line), "JSON-RPC frame"))
        except DshSdkError as error:
            self._fail(error)
        except (ValueError, OSError, KeyError, TypeError) as error:
            # 解析异常可能含有原始行，通过固定信息报告协议失败。
            self._fail(DshProtocolError(f"DSH SDK 标准输出格式无效：{type(error).__name__}"))
        else:
            if not self._closing:
                try:
                    async with asyncio.timeout(1):
                        await self.process.wait()
                        await asyncio.shield(self._stderr)
                except TimeoutError:
                    self._fail(self.process_error("DSH SDK 提前关闭标准输出"))
                except (OSError, ValueError):
                    self._fail(self.process_error("DSH SDK 退出时读取诊断失败"))
            self._fail(self.process_error("DSH SDK 进程已退出或关闭了标准输出"))
        # 协议失败后继续抽干管道，关闭仍可回收子进程。
        while await stream.read(4096):
            pass

    async def close(self, timeout: float) -> None:
        self._closing = True
        prior_failure = self._failure
        try:
            if prior_failure is None:
                async with asyncio.timeout(timeout):
                    await self.call("shutdown")
        except TimeoutError as error:
            raise self.process_error("DSH SDK shutdown 应答超时") from error
        finally:
            try:
                await _stop_process(self.process, timeout)
            finally:
                self._reader.cancel()
                self._stderr.cancel()
                await asyncio.gather(self._reader, self._stderr, return_exceptions=True)
                self._fail(self.process_error("DSH SDK 连接已关闭"))
        if prior_failure is not None:
            raise prior_failure
        if self.process.returncode != 0:
            raise self.process_error("DSH SDK 进程以非零状态退出")


@dataclass(slots=True)
class _Approval:
    rpc_id: RpcId
    session_id: str
    call_id: str | None
    settled: asyncio.Event = field(default_factory=asyncio.Event)
    answered: bool = False
    outcome: ApprovalOutcome | None = None


@dataclass(slots=True)
class _Turn:
    ref: EngineSessionRef
    state: PermissionState
    request: TaskRequest | WorkspaceToolReplay
    events: asyncio.Queue[NormalizedEngineEvent] = field(default_factory=asyncio.Queue)
    approvals: dict[str, _Approval] = field(default_factory=dict)
    asked: dict[tuple[str, str | None, str], deque[str]] = field(default_factory=dict)
    calls: dict[tuple[str, str], tuple[str, Any]] = field(default_factory=dict)
    changed_files: dict[str, None] = field(default_factory=dict)
    prompt_ready: asyncio.Event = field(default_factory=asyncio.Event)
    message_claimed: asyncio.Event = field(default_factory=asyncio.Event)
    settled: asyncio.Event = field(default_factory=asyncio.Event)
    descendants: set[str] = field(default_factory=set)
    prompt_id: str | None = None
    logged_message_id: str | None = None
    native_turn: int | None = None
    end_reason: JsonObject | None = None
    summary: str = ""
    replay_call_id: str | None = None
    replay_result_seen: bool = False

    def emit(self, event_type: EngineEventType, source: str | None = None, **payload: Any) -> None:
        if isinstance(self.request, WorkspaceToolReplay):
            payload["replay_of"] = self.request.original_call_id
        self.events.put_nowait(NormalizedEngineEvent(
            event_type, self.request.turn_id,
            {"engine_session_id": source or self.ref.session_id,
             "native_turn": self.native_turn, **payload},
        ))

    def feed_event(self, source: str, event: JsonObject) -> None:
        kind = _str(event, "type")
        if kind in (_REPLAY_STARTED, _REPLAY_COMPLETED):
            if source == self.ref.session_id and isinstance(self.request, WorkspaceToolReplay):
                self._feed_replay(kind, _object(event.get("data"), "tool replay"), self.request)
            return
        if kind not in (
            "turn/start", "turn/end", "user/message", "assistant/message", "tool/call",
            "tool/result", "approval/asked", "approval/decided",
        ):
            return
        data = _object(event.get("data"), "session.event.data")
        root = source == self.ref.session_id
        if root and kind == "turn/start" and self.native_turn is None:
            if type(data.get("turn")) is not int:
                raise DshProtocolError("DSH turn/start 缺少有效的回合编号")
            self.native_turn = data["turn"]
            self.emit(
                "turn.started", task_id=self.request.task_id, driver_id=self.ref.driver_id,
                model=self.ref.model.model, permission_preset=self.state.preset,
            )
        elif root and self.native_turn is None:
            return
        elif root and kind == "user/message" and self.end_reason is None:
            if data["source"]["kind"] == "user" and self.logged_message_id is None:
                self.logged_message_id = _str(data, "id")
                self.message_claimed.set()
        elif root and kind == "assistant/message" and data["turn"] == self.native_turn:
            self.summary = _text(data["message"]["content"])
        elif root and kind == "turn/end" and data["turn"] == self.native_turn:
            self.end_reason = _object(data["reason"], "turn/end.reason")
        elif kind == "tool/call" and (not root or data["turn"] == self.native_turn):
            self._tool_call(source, data)
        elif kind == "tool/result" and (not root or data["turn"] == self.native_turn):
            self._tool_result(source, data)
        elif kind == "approval/asked":
            key = (source, data.get("callId"), _str(data, "toolName"))
            self.asked.setdefault(key, deque()).append(_str(data, "id"))
        elif kind == "approval/decided":
            self._approval_decided(source, data)

    def _feed_replay(self, kind: str, data: JsonObject, request: WorkspaceToolReplay) -> None:
        if (self.native_turn is None or data.get("turn") != self.native_turn
                or data.get("originalTurn") != request.original_native_turn
                or data.get("originalCallId") != request.original_call_id):
            raise DshProtocolError("精准重放审计记录与请求不一致")
        source = self.ref.session_id
        message_id = _str(data, "messageId")
        if kind == _REPLAY_STARTED:
            if self.replay_call_id is not None or self.logged_message_id is not None:
                raise DshProtocolError("精准重放产生重复的原生调用记录")
            self.replay_call_id = _str(data, "callId")
            self.logged_message_id = message_id
            self.message_claimed.set()
            self._tool_call(source, data)
            return
        message = _object(data.get("message"), "tool replay result")
        if (self.replay_result_seen or self.replay_call_id != _str(message, "toolCallId")
                or self.logged_message_id != message_id):
            raise DshProtocolError("精准重放结果与原生开始记录不一致")
        self.replay_result_seen = True
        self._tool_result(source, data)

    def _tool_call(self, source: str, data: JsonObject) -> None:
        call_id = _str(data, "callId")
        name = _str(data, "name")
        raw_args = _str(data, "arguments")
        try:
            args = json.loads(raw_args)
        except json.JSONDecodeError:
            # 非法参数仍交由 DSH 裁决；记录模型提交的原始参数。
            args = raw_args
        self.calls[source, call_id] = (name, args)
        self.emit("tool.started", source, tool_call_id=call_id, tool_name=name,
                  category=_TOOL_CATEGORIES.get(name, "other"), summary=name, args=args)

    def _tool_result(self, source: str, data: JsonObject) -> None:
        message = _object(data["message"], "tool/result.message")
        call_id = _str(message, "toolCallId")
        call = self.calls.pop((source, call_id), None)
        ok = not message.get("isError", False)
        error = data.get("error")
        meta = data.get("meta")
        fields = meta if isinstance(meta, dict) else {}
        diffs = fields.get("diffs")
        content = message["content"]
        category = _TOOL_CATEGORIES.get(call[0]) if call else None
        if ok and category == "write":
            for candidate in (fields, *(diffs or [])):
                if isinstance(candidate, dict) and isinstance(path := candidate.get("path"), str):
                    self.changed_files[path] = None
        exit_code = fields.get("exitCode")
        if exit_code is None and ok and category == "shell" and len(content) == 1:
            # 与 DSH 终端卡共用原生尾标记协议，工具 isError 仍保留原义。
            if match := _SHELL_EXIT.search(_text(content)):
                exit_code = int(match[1])
        error_code = error.get("code") if isinstance(error, dict) else None
        extra: JsonObject = {}
        if diagnostic := _sandbox_diagnostic(ok, category, error_code, content):
            extra["diagnostic"] = diagnostic
        self.emit("tool.completed", source, tool_call_id=call_id, ok=ok,
                  error_code=error_code, exit_code=exit_code, diff_summary=diffs,
                  result=content, raw_error=error, meta=meta, **extra)

    def approve(self, source: str, rpc_id: RpcId, data: JsonObject) -> None:
        name, call_id = _str(data, "toolName"), data.get("callId")
        key = (source, call_id, name)
        if key not in self.asked:
            raise DshProtocolError("原生审批请求缺少对应的 approval/asked")
        queued = self.asked[key]
        approval_id = queued.popleft()
        if not queued:
            del self.asked[key]
        self.approvals[approval_id] = _Approval(rpc_id, source, call_id)
        _, args = self.calls.get((source, call_id), (name, None)) if call_id else (name, None)
        target = None
        if isinstance(args, dict):
            target = args.get("command") or args.get("file_path") or args.get("path")
        self.emit("approval.requested", source, approval_id=approval_id, call_id=call_id,
                  tool_name=name, reason=data.get("reason"), summary=name,
                  command_or_path=target, args=args)

    def _approval_decided(self, source: str, data: JsonObject) -> None:
        approval_id = _str(data, "id")
        pending = self.approvals.pop(approval_id, None)
        if pending is None:
            return
        if source != pending.session_id:
            raise DshProtocolError("原生审批裁决与请求的会话不一致")
        outcome = _str(data, "outcome")
        pending.settled.set()
        if outcome not in _APPROVAL_OUTCOMES:
            # 原生工具错误继续通过 tool/result 暴露；端口不会把 unavailable 报成 rejected。
            return
        pending.outcome = data["outcome"]
        self.emit("approval.resolved", source, approval_id=approval_id, outcome=outcome,
                  call_id=pending.call_id)

    def finish(self) -> None:
        task_id = self.request.task_id
        if self.end_reason is None:
            raise DshProtocolError("session/wait 已返回，缺少当前回合的原生 turn/end")
        kind = _str(self.end_reason, "kind")
        if self.logged_message_id != self.prompt_id and (
            self.logged_message_id is not None or kind == "completed"
        ):
            raise DshProtocolError("DSH 回合记录与 prompt 回执的消息 ID 不一致")
        if kind == "completed":
            if isinstance(self.request, WorkspaceToolReplay) and not self.replay_result_seen:
                raise DshProtocolError("精准重放回合缺少原生工具结算记录")
            self.emit("turn.completed", task_id=task_id, summary=self.summary,
                      changed_files=list(self.changed_files))
        elif kind == "aborted" and _str(_object(self.end_reason.get("reason"), "abort"), "kind") == "user":
            self.emit("turn.cancelled", task_id=task_id)
        else:
            failure = self.end_reason.get("error")
            code = _str(_object(failure, "turn/end.error"), "code") if failure is not None else kind
            self.emit("turn.failed", task_id=task_id, raw_error=self.end_reason, error_code=code)


@dataclass(frozen=True, slots=True)
class NativeTurnState:
    last_turn: int
    open_turn_start_seq: int | None
    status: str


@dataclass(slots=True)
class _Session:
    ref: EngineSessionRef
    rpc: _Rpc
    state: PermissionState
    control: asyncio.Lock = field(default_factory=asyncio.Lock)
    turns: dict[str, _Turn] = field(default_factory=dict)
    used_turn_ids: set[str] = field(default_factory=set)
    child_turns: dict[str, _Turn] = field(default_factory=dict)
    native: _Turn | None = None
    watcher: asyncio.Task[None] | None = None
    failure: DshSdkError | None = None


@dataclass(frozen=True, slots=True)
class _Route:
    cwd: Path
    model: ModelSelection
    instructions: str | None


class DshSdkDriver(ExecutionDriver):
    driver_id = "dsh_sdk"

    def __init__(
        self,
        *,
        default_model: ModelSelection = ModelSelection("deepseek-official", "deepseek-official"),
        launch: SdkLauncher = desktop_sdk_launch,
        request_timeout: float = 60.0,
        shutdown_timeout: float = 5.0,
    ) -> None:
        if request_timeout <= 0 or shutdown_timeout <= 0:
            raise ValueError("DSH 请求和关闭的超时必须大于零")
        self._default_model = default_model
        self._launch = launch
        self._request_timeout = request_timeout
        self._shutdown_timeout = shutdown_timeout
        self._connections: dict[_Route, _Rpc] = {}
        self._sessions: dict[str, _Session] = {}
        self._activities: set[asyncio.Task[None]] = set()
        self._lifecycle = asyncio.Lock()
        self._closing: asyncio.Task[None] | None = None

    async def __aenter__(self) -> "DshSdkDriver":
        self._ensure_open()
        return self

    async def __aexit__(self, *_: Any) -> None:
        await self.aclose()

    def _ensure_open(self) -> None:
        if self._closing is not None:
            raise DshSdkError("DSH 执行驱动已关闭")

    async def probe_capabilities(self) -> DriverCapabilities:
        await self.list_models()
        return DriverCapabilities(
            tuple(_PERMISSIONS), supports_resume=True, supports_cancel=True,
            streams_assistant=True, streams_tool_output=False, native_approvals=True,
            supports_steer=True, supports_queued_followup=True,
        )

    async def list_models(self) -> list[ProviderModelInfo]:
        async with self._lifecycle:
            self._ensure_open()
            argv, env = self._launch(list_models=True)
            process = await _spawn(argv, env)
            assert process.stdout is not None and process.stderr is not None
            ring = _StderrRing(env)
            stderr = asyncio.create_task(ring.drain(process.stderr))
            try:
                async with asyncio.timeout(self._request_timeout):
                    line = await process.stdout.readline()
                    extra = await process.stdout.readline()
                    code = await process.wait()
                    await stderr
            except TimeoutError as error:
                raise DshProcessError("DSH 模型清单查询超时", process.returncode,
                                      ring.snapshot()) from error
            finally:
                try:
                    await _stop_process(process, self._shutdown_timeout)
                finally:
                    stderr.cancel()
                    await asyncio.gather(stderr, return_exceptions=True)
            if code:
                raise DshProcessError("DSH 模型清单进程失败", code, ring.snapshot())
            if not line or extra:
                raise DshProtocolError("DSH 模型清单须返回一行 JSON")
            try:
                providers = json.loads(line)
            except (ValueError, UnicodeError) as error:
                raise DshProtocolError("DSH 模型清单返回无效 JSON") from error
            if not isinstance(providers, list):
                raise DshProtocolError("DSH 模型清单须返回 Provider 列表")
            result = []
            for entry in providers:
                provider = _object(entry, "Provider")
                name = _str(provider, "provider")
                models = provider.get("models")
                if not isinstance(models, list) or any(not isinstance(m, str) for m in models):
                    raise DshProtocolError("DSH Provider 的 models 必须是模型标识列表")
                result.extend(ProviderModelInfo(name, model) for model in models)
            return result

    async def _connect(self, route: _Route) -> _Rpc:
        existing = self._connections.get(route)
        if existing is not None:
            return existing
        argv, launch_env = self._launch(list_models=False)
        env = dict(launch_env)
        env.pop("PHAINON_DSH_INSTRUCTIONS", None)
        if route.instructions is not None:
            env["PHAINON_DSH_INSTRUCTIONS"] = route.instructions
        process = await _spawn(argv, env, cwd=route.cwd)
        children: dict[str, str] = {}
        rpc = _Rpc(process, lambda method, params, i: self._consume(
            rpc, children, method, params, i,
        ), self._request_timeout, env)
        params: JsonObject = {"cwd": str(route.cwd), "provider": route.model.provider,
                              "model": route.model.model, "approvalRequests": True}
        if route.model.reasoning_effort is not None:
            params["reasoningEffort"] = route.model.reasoning_effort
        try:
            hello = _object(await rpc.call("initialize", params), "initialize result")
            if _object(hello.get("serverInfo"), "serverInfo").get("name") != (
                "deepseek-harness-sdk-runtime"
            ):
                raise DshProtocolError("子进程未提供预期的 DSH SDK 身份")
        except BaseException as error:
            # 初始化异常仍为主错误，关闭失败单独附在同一次异常上。
            try:
                await rpc.close(self._shutdown_timeout)
            except (DshSdkError, TimeoutError) as cleanup:
                if cleanup is not error:
                    error.add_note(f"DSH SDK 进程清理失败：{cleanup}")
            raise
        self._connections[route] = rpc
        return rpc

    async def open_session(
        self,
        project: ProjectRef,
        stored_ref: EngineSessionRef | None = None,
        *,
        permission_preset: PermissionPreset | None = None,
        developer_instructions: str | None = None,
        model_override: ModelSelection | None = None,
    ) -> EngineSessionRef:
        self._ensure_open()
        cwd = Path(project.cwd).resolve(strict=True)
        if not cwd.is_dir():
            raise NotADirectoryError(cwd)
        if permission_preset is not None:
            _permission(permission_preset)
        if stored_ref is not None:
            if stored_ref.driver_id != self.driver_id or stored_ref.project_cwd != cwd:
                raise ValueError("保存的执行会话与驱动或项目目录不一致")
            if str(UUID(stored_ref.session_id)) != stored_ref.session_id:
                raise ValueError("保存的 DSH 会话标识必须为标准 UUID")
        session_id = stored_ref.session_id if stored_ref else str(uuid4())
        model = model_override or (stored_ref.model if stored_ref else self._default_model)
        ref = EngineSessionRef(self.driver_id, session_id, cwd, model)
        async with self._lifecycle:
            self._ensure_open()
            if session_id in self._sessions:
                raise ValueError("DSH 会话已经打开")
            rpc = await self._connect(_Route(cwd, model, developer_instructions))
            if stored_ref is not None:
                await rpc.call("session/resume", {"sessionId": session_id})
            else:
                await rpc.call("session/working-directory/get", {"sessionId": session_id})
            if permission_preset is not None:
                await self._command(rpc, session_id, f"/permission {permission_preset}")
            state = await self._read_permission(rpc, session_id)
            if permission_preset is not None and state.preset != permission_preset:
                raise DshProtocolError("DSH 未启用所请求的权限预设")
            self._sessions[session_id] = _Session(ref, rpc, state)
        return ref

    def _session(self, ref: EngineSessionRef) -> _Session:
        self._ensure_open()
        session = self._sessions.get(ref.session_id)
        if session is None or session.ref != ref:
            raise ValueError("执行会话未在当前 DSH 驱动打开")
        return session

    @staticmethod
    async def _command(rpc: _Rpc, session_id: str, text: str, **control: Any) -> JsonObject:
        params = {**_text_params(session_id, text), **control}
        query = _object(await rpc.call("session/query", params), "query")
        if query.get("kind") != "command":
            raise DshProtocolError(f"DSH SDK 没有将 {text.split()[0]} 识别为原生命令")
        execution = _object(query.get("execution"), "query.execution")
        result = _object(execution.get("result"), "query.execution.result")
        if result.get("kind") != "success":
            raise DshRpcError(text.split()[0], {"message": _str(result, "text"), "data": result})
        return query

    async def _read_permission(self, rpc: _Rpc, session_id: str) -> PermissionState:
        result = _object(await rpc.call("session/permission", {"sessionId": session_id}),
                         "session/permission")
        return _permission(_str(result, "current"))

    async def get_permission_state(self, session_ref: EngineSessionRef) -> PermissionState:
        session = self._session(session_ref)
        async with session.control:
            session.state = await self._read_permission(session.rpc, session_ref.session_id)
            return session.state

    async def set_permission_preset(
        self, session_ref: EngineSessionRef, preset: PermissionPreset,
    ) -> PermissionState:
        _permission(preset)
        session = self._session(session_ref)
        async with session.control:
            if session.turns:
                raise DshSdkError("请在 DSH 回合结算后切换权限预设")
            await self._command(session.rpc, session_ref.session_id, f"/permission {preset}")
            session.state = await self._read_permission(session.rpc, session_ref.session_id)
            if session.state.preset != preset:
                raise DshProtocolError("DSH 未启用所请求的权限预设")
            return session.state

    def get_runtime_pid(self, session_ref: EngineSessionRef) -> int:
        return self._session(session_ref).rpc.process.pid

    def get_stderr_diagnostics(self, session_ref: EngineSessionRef) -> tuple[str, ...]:
        return self._session(session_ref).rpc.ring.snapshot()

    async def get_turn_state(self, session_ref: EngineSessionRef) -> NativeTurnState:
        session = self._session(session_ref)
        result = _object(await session.rpc.call("session/turn-state", {
            "sessionId": session_ref.session_id,
        }), "session/turn-state")
        last_turn = result.get("lastTurn")
        open_seq = result.get("openTurnStartSeq")
        status = _str(result, "status")
        if type(last_turn) is not int or (open_seq is not None and type(open_seq) is not int):
            raise DshProtocolError("DSH 返回无效的原生回合编号")
        if status not in ("idle", "running"):
            raise DshProtocolError("DSH 返回无效的原生执行状态")
        return NativeTurnState(last_turn, open_seq, status)

    def _track(self, activity: asyncio.Task[None]) -> None:
        self._activities.add(activity)
        activity.add_done_callback(self._activities.discard)

    def _submit(
        self, session: _Session, request: TaskRequest | WorkspaceToolReplay, expected: int | None,
    ) -> _Turn:
        self._ensure_open()
        if session.failure is not None:
            raise session.failure
        if request.turn_id in session.used_turn_ids:
            raise ValueError("该回合标识已在 DSH 会话中使用")
        turn = _Turn(session.ref, session.state, request)
        session.used_turn_ids.add(request.turn_id)
        session.turns[request.turn_id] = turn
        self._track(asyncio.create_task(self._enqueue(session, turn, expected)))
        return turn

    def run_turn(
        self, session_ref: EngineSessionRef, request: TaskRequest,
    ) -> AsyncIterator[NormalizedEngineEvent]:
        return self._run_request(session_ref, request)

    def replay_workspace_tool(
        self, session_ref: EngineSessionRef, request: WorkspaceToolReplay,
    ) -> AsyncIterator[NormalizedEngineEvent]:
        return self._run_request(session_ref, request)

    async def _run_request(
        self, session_ref: EngineSessionRef, request: TaskRequest | WorkspaceToolReplay,
    ) -> AsyncIterator[NormalizedEngineEvent]:
        session = self._session(session_ref)
        async with session.control:
            if session.turns:
                raise DshSdkError("当前 DSH 会话已有执行回合")
            turn = self._submit(session, request, None)
        async with aclosing(self._events(session, turn)) as events:
            async for event in events:
                yield event

    async def queue_followup(
        self, session_ref: EngineSessionRef, active_turn_id: str, request: TaskRequest,
    ) -> AsyncIterator[NormalizedEngineEvent]:
        # 原生 inbox 一次领取整个批次，因此每个活动回合只提交一个独立追发。
        session = self._session(session_ref)
        previous = await self._await_claim(session, active_turn_id)
        if isinstance(previous.request, WorkspaceToolReplay):
            raise DshSdkError("精准重放完成后才能提交新任务")
        async with session.control:
            expected = self._expect_active(session, previous)
            if any(turn.native_turn is None for turn in session.turns.values()):
                raise DshSdkError("当前回合已有一条排队追发")
            turn = self._submit(session, request, expected)
        async with aclosing(self._events(session, turn)) as events:
            async for event in events:
                yield event

    async def _events(self, session: _Session, turn: _Turn) -> AsyncIterator[NormalizedEngineEvent]:
        try:
            while True:
                event = await turn.events.get()
                yield event
                if event.event_type in ("turn.completed", "turn.failed", "turn.cancelled"):
                    return
        finally:
            if not turn.settled.is_set() and self._closing is None:
                self._track(asyncio.create_task(self._abandon(session, turn)))

    async def _enqueue(self, session: _Session, turn: _Turn, expected: int | None) -> None:
        request = turn.request
        if isinstance(request, WorkspaceToolReplay):
            method = "session/replay-tool"
            params: JsonObject = {"sessionId": session.ref.session_id,
                                  "nativeTurn": request.original_native_turn,
                                  "callId": request.original_call_id}
        else:
            method = "session/prompt"
            params = _text_params(session.ref.session_id, request.prompt)
            if expected is not None:
                params["expectedTurn"] = expected
        try:
            receipt = _object(await session.rpc.call(method, params), f"{method} receipt")
            turn.prompt_id = _str(receipt, "messageId")
            turn.prompt_ready.set()
            self._settle(session, turn)
            if not turn.settled.is_set() and session.watcher is None:
                session.watcher = asyncio.create_task(self._watch(session))
                self._track(session.watcher)
        except DshSdkError as error:
            if not isinstance(error, DshRpcError):
                session.failure = error
            self._settle(session, turn, error=error)

    async def _watch(self, session: _Session) -> None:
        # 同一会话只维持一个原生空闲等待；持久 turn/end 各自交付终态。
        try:
            while awaiting := tuple(t for t in session.turns.values() if t.prompt_id is not None):
                try:
                    await session.rpc.call("session/wait", {"sessionId": session.ref.session_id},
                                           wait=True)
                except DshSdkError as error:
                    for turn in awaiting:
                        self._settle(session, turn, error=error)
                else:
                    for turn in awaiting:
                        self._settle(session, turn, required=True)
        finally:
            session.watcher = None

    @staticmethod
    def _settle(
        session: _Session, turn: _Turn, *, required: bool = False, error: DshSdkError | None = None,
    ) -> None:
        if turn.settled.is_set():
            return
        has_followup = any(other is not turn and other.end_reason is None
                           for other in session.turns.values())
        ready = (has_followup and turn.prompt_id is not None and turn.end_reason is not None
                 and not turn.descendants)
        if not (ready or required or error is not None):
            return
        try:
            if error is not None:
                raise error
            turn.finish()
        except DshSdkError as failure:
            turn.emit("turn.failed", task_id=turn.request.task_id, error_code=failure.code,
                      raw_error=failure.details())
        finally:
            turn.settled.set()
            turn.prompt_ready.set()
            turn.message_claimed.set()
            for pending in turn.approvals.values():
                pending.settled.set()
            if session.native is turn:
                session.native = None
            for child_id in turn.descendants:
                if session.child_turns.get(child_id) is turn:
                    del session.child_turns[child_id]
            del session.turns[turn.request.turn_id]

    async def resolve_approval(
        self, session_ref: EngineSessionRef, approval_id: str, outcome: ApprovalOutcome,
    ) -> None:
        if outcome not in _APPROVAL_OUTCOMES:
            raise ValueError("审批裁决不在执行端口的允许范围内")
        session = self._session(session_ref)
        pending = next((turn.approvals[approval_id] for turn in session.turns.values()
                        if approval_id in turn.approvals), None)
        if pending is None or pending.answered:
            raise DshSdkError("指定的 DSH 审批已结算或不属于当前执行回合")
        pending.answered = True
        await session.rpc.answer(pending.rpc_id, outcome)
        await asyncio.wait_for(pending.settled.wait(), self._request_timeout)
        if pending.outcome != outcome:
            raise DshSdkError(f"DSH 未确认提交的裁决；原生裁决：{pending.outcome}")

    @staticmethod
    async def _await_claim(session: _Session, turn_id: str) -> _Turn:
        turn = session.native
        if turn is None or turn.request.turn_id != turn_id:
            raise ValueError("指定的回合未在当前 DSH 会话执行")
        await turn.prompt_ready.wait()
        await turn.message_claimed.wait()
        return turn

    @staticmethod
    def _expect_active(session: _Session, turn: _Turn) -> int:
        if session.native is not turn or turn.end_reason is not None or turn.native_turn is None:
            raise DshSdkError("指定的 DSH 原生回合已结算或尚未开始")
        if turn.logged_message_id != turn.prompt_id:
            raise DshProtocolError("DSH 回合的消息不属于当前控制请求")
        return turn.native_turn

    async def steer_turn(self, session_ref: EngineSessionRef, amendment: TaskAmendment) -> None:
        if amendment.source not in ("user", "character") or not amendment.text.strip():
            raise ValueError("DSH 纠偏需要明确的消息来源与非空正文")
        session = self._session(session_ref)
        turn = await self._await_claim(session, amendment.turn_id)
        if isinstance(turn.request, WorkspaceToolReplay):
            raise DshSdkError("精准重放沿用原工具参数")
        async with session.control:
            expected = self._expect_active(session, turn)
            result = await self._command(session.rpc, session_ref.session_id,
                                         f"/steer {amendment.text}", expectedTurn=expected,
                                         source=amendment.source)
            _str(result, "messageId")

    async def cancel_turn(self, session_ref: EngineSessionRef, turn_id: str) -> None:
        session = self._session(session_ref)
        turn = await self._await_claim(session, turn_id)
        async with session.control:
            expected = self._expect_active(session, turn)
            await self._command(session.rpc, session_ref.session_id, "/cancel", expectedTurn=expected)

    async def _abandon(self, session: _Session, turn: _Turn) -> None:
        await turn.prompt_ready.wait()
        await turn.message_claimed.wait()
        async with session.control:
            if self._closing is not None or session.native is not turn or turn.end_reason is not None:
                return
            try:
                expected = self._expect_active(session, turn)
                await self._command(session.rpc, session.ref.session_id, "/cancel",
                                    expectedTurn=expected)
            except DshSdkError as error:
                if turn.end_reason is None:
                    session.failure = error
                    self._settle(session, turn, error=error)

    def _consume(
        self, rpc: _Rpc, children: dict[str, str], method: str, params: JsonObject,
        rpc_id: RpcId | None,
    ) -> JsonObject | None:
        if rpc_id is not None and method != "approval/request":
            return {"error": {"code": -32601, "message": "Unsupported SDK host request"}}
        if method in ("subagent.started", "subagent.finished"):
            parent = _str(params, "parentSessionId")
            source = _str(params, "childSessionId")
            root = children.get(parent, parent)
            children[source] = root
        elif method in ("session.event", "session.delta", "approval/request"):
            source = _str(params, "sessionId")
            root = children.get(source, source)
        else:
            return None
        session = self._sessions.get(root)
        if session is None or session.rpc is not rpc:
            return {"result": {"outcome": "cancelled"}} if rpc_id is not None else None
        event = _object(params.get("event"), "session.event") if method == "session.event" else None
        kind = event.get("type") if event is not None else None
        if source == root and kind == "turn/start":
            session.native = next((t for t in session.turns.values() if t.native_turn is None), None)
        if source == root and kind == "permission/preset":
            assert event is not None
            session.state = _permission(_str(event["data"], "preset"))
            if session.native is not None:
                session.native.emit("permission.changed", root, **asdict(session.state))
        turn = session.native if source == root else session.child_turns.get(source)
        if method in ("subagent.started", "subagent.finished") and turn is None:
            turn = session.native if parent == root else session.child_turns.get(parent)
        if source != root and turn is None and kind == "turn/start":
            turn = session.native
            if turn is not None:
                session.child_turns[source] = turn
                turn.descendants.add(source)
        if turn is None:
            # 审批只交给持有该会话和执行回合的调用方，孤立请求保持关闭。
            return {"result": {"outcome": "cancelled"}} if rpc_id is not None else None
        if rpc_id is not None:
            turn.approve(source, rpc_id, params)
        elif event is not None:
            turn.feed_event(source, event)
            if source == root and kind == "turn/end":
                session.native = None
                self._settle(session, turn)
        elif method == "session.delta" and source == root:
            delta_kind = _str(params, "kind")
            if delta_kind not in ("text", "reasoning"):
                raise DshProtocolError("DSH 模型增量类型无效")
            turn.emit("assistant.delta" if delta_kind == "text" else "assistant.thinking", source,
                      delta=_str(params, "delta"))
        elif method == "subagent.started":
            session.child_turns[source] = turn
            turn.descendants.add(source)
            turn.emit("subagent.spawned", source, subagent_id=source, parent_session_id=parent,
                      role=None, task_summary=None)
        elif method == "subagent.finished":
            session.child_turns.pop(source, None)
            turn.descendants.discard(source)
            turn.emit("subagent.completed", source, subagent_id=source, parent_session_id=parent,
                      provider=_str(params, "provider"), stop_reason=_str(params, "stopReason"),
                      ok=_str(params, "status") == "ok",
                      summary=_text(params.get("lastAssistantMessage", [])))
            self._settle(session, turn)
        return None

    async def _close(self) -> None:
        async with self._lifecycle:
            errors = await asyncio.gather(*(
                rpc.close(self._shutdown_timeout) for rpc in self._connections.values()
            ), return_exceptions=True)
            await asyncio.gather(*self._activities)
            self._connections.clear()
            self._sessions.clear()
        failures = [error for error in errors if isinstance(error, Exception)]
        if failures:
            raise ExceptionGroup("DSH SDK 关闭失败", failures)

    async def aclose(self) -> None:
        if self._closing is None:
            self._closing = asyncio.create_task(self._close())
        await asyncio.shield(self._closing)
