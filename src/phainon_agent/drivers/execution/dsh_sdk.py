import asyncio
import json
import re
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import aclosing
from dataclasses import dataclass
from functools import cache
from importlib.resources import files
from pathlib import Path
from typing import Any, Protocol
from uuid import UUID, uuid4

from runtimes.dsh import desktop_sdk_launch

from phainon_agent.core.execution import (
    ApprovalOutcome,
    DriverCapabilities,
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

from .dsh_rpc import (
    DshProcessError as DshProcessError,
    DshProtocolError as DshProtocolError,
    DshRouteError,
    DshRpcError as DshRpcError,
    DshSdkError as DshSdkError,
    JsonObject,
    RpcId as RpcId,
    _list_models,
    _object,
    _Rpc,
    _spawn,
    _str,
    _text_params,
)
from .dsh_events import _consume
from .dsh_turn import (
    _APPROVAL_OUTCOMES,
    _bind_prompt_receipt,
    _PERMISSIONS,
    _permission,
    _Session,
    _settle,
    _Turn,
)

_VERSION = re.compile(r"\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:alpha|beta|rc)\.\d{1,5})?", re.ASCII)


@cache
def _server_info() -> dict[str, str]:
    manifest = json.loads(files("runtimes.dsh").joinpath("manifest.json").read_text("utf-8"))
    return {"name": manifest["serverInfo"]["name"], "version": manifest["serverInfo"]["version"]}


def _check_server_info(info: JsonObject) -> None:
    expected = _server_info()
    name = info.get("name")
    if name != expected["name"]:
        shown = name if isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9._:@/-]{1,80}", name) else "未知"
        raise DshProtocolError(
            f"DSH SDK 初始化 serverInfo 身份不匹配：要求 {expected['name']}，实际 {shown}"
        )
    actual = info.get("version")
    if actual != expected["version"]:
        shown = actual if isinstance(actual, str) and _VERSION.fullmatch(actual) else "未知"
        raise DshProtocolError(
            f"DSH SDK 初始化 serverInfo 协议版本不匹配：要求 {expected['version']}，实际 {shown}"
        )


class SdkLauncher(Protocol):
    def __call__(
        self, *, list_models: bool = False, dialogue: bool = False, probe: bool = False,
    ) -> tuple[Sequence[str], Mapping[str, str]]: ...


@dataclass(frozen=True, slots=True)
class NativeTurnState:
    last_turn: int
    open_turn_start_seq: int | None
    status: str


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
        default_model: ModelSelection = ModelSelection("deepseek-official", "deepseek-flash"),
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
        async with self._lifecycle:
            self._ensure_open()
            await self._connect(_Route(Path.cwd().resolve(), self._default_model, None))
        return DriverCapabilities(
            tuple(_PERMISSIONS), supports_resume=True, supports_cancel=True,
            streams_assistant=True, streams_tool_output=False, native_approvals=True,
            supports_steer=True, supports_queued_followup=True,
        )

    async def list_models(self) -> list[ProviderModelInfo]:
        async with self._lifecycle:
            self._ensure_open()
            argv, env = self._launch(list_models=True)
            return await _list_models(
                argv, env, request_timeout=self._request_timeout,
                shutdown_timeout=self._shutdown_timeout,
            )

    async def _connect(self, route: _Route) -> _Rpc:
        existing = self._connections.get(route)
        if existing is not None:
            return existing
        argv, launch_env = self._launch(list_models=False)
        env = dict(launch_env)
        env.pop("PHAINON_DSH_INSTRUCTIONS", None)
        if route.instructions is not None:
            env["PHAINON_DSH_INSTRUCTIONS"] = route.instructions
        env["PHAINON_DSH_REQUIRED_PROVIDER"] = route.model.provider
        env["PHAINON_DSH_REQUIRED_MODEL"] = route.model.model
        process = await _spawn(argv, env)
        children: dict[str, str] = {}
        rpc = _Rpc(process, lambda method, params, i: _consume(
            self._sessions, rpc, children, method, params, i,
        ), self._request_timeout, env)
        params: JsonObject = {"cwd": str(route.cwd), "provider": route.model.provider,
                              "model": route.model.model, "approvalRequests": True}
        if route.model.reasoning_effort is not None:
            params["reasoningEffort"] = route.model.reasoning_effort
        try:
            hello = _object(await rpc.call("initialize", params), "initialize result")
            info = _object(hello.get("serverInfo"), "serverInfo")
            _check_server_info(info)
            rpc.negotiate_capabilities(hello)
        except BaseException as error:
            # 初始化异常仍为主错误，关闭失败单独附在同一次异常上。
            try:
                await rpc.close(self._shutdown_timeout)
            except (DshSdkError, TimeoutError) as cleanup:
                if cleanup is not error:
                    error.add_note(f"DSH SDK 进程清理失败：{cleanup}")
            route_label = f"执行线路 {route.model.provider}/{route.model.model}"
            if isinstance(error, DshRpcError):
                raise DshRouteError(route.model.provider, route.model.model, error) from error
            if isinstance(error, DshProcessError):
                raise DshProcessError(
                    f"{route_label}：{error}", error.returncode, error.stderr,
                ) from error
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
            atomic_permission = stored_ref is not None and rpc.resume_permission_mode
            if stored_ref is not None:
                params = {"sessionId": session_id}
                if atomic_permission and permission_preset is not None:
                    params["permissionMode"] = permission_preset
                await rpc.call("session/resume", params)
            else:
                await rpc.call("session/working-directory/get", {"sessionId": session_id})
            if permission_preset is not None and not atomic_permission:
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
        def bind_receipt(result: Any) -> None:
            receipt = _object(result, f"{method} receipt")
            turn.prompt_id = _str(receipt, "messageId")
            _bind_prompt_receipt(session)
            turn.prompt_ready.set()
        try:
            await session.rpc.call(method, params, on_result=bind_receipt)
            _settle(session, turn)
            if not turn.settled.is_set() and session.watcher is None:
                session.watcher = asyncio.create_task(self._watch(session))
                self._track(session.watcher)
        except DshSdkError as error:
            if not isinstance(error, DshRpcError):
                session.failure = error
            _settle(session, turn, error=error)

    async def _watch(self, session: _Session) -> None:
        # 同一会话只维持一个原生空闲等待；持久 turn/end 各自交付终态。
        try:
            while awaiting := tuple(t for t in session.turns.values() if t.prompt_id is not None):
                try:
                    await session.rpc.call("session/wait", {"sessionId": session.ref.session_id},
                                           wait=True)
                except DshSdkError as error:
                    for turn in awaiting:
                        _settle(session, turn, error=error)
                else:
                    for turn in awaiting:
                        _settle(session, turn, required=True)
        finally:
            session.watcher = None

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
                    _settle(session, turn, error=error)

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
