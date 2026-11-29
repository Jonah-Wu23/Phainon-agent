import asyncio
import json
import re
from collections import deque
from dataclasses import asdict, dataclass, field
from typing import Any

from phainon_agent.core.execution import (
    ApprovalOutcome,
    EngineEventType,
    EngineSessionRef,
    NormalizedEngineEvent,
    PermissionPreset,
    PermissionState,
    TaskRequest,
    WorkspaceToolReplay,
)

from .dsh_rpc import DshProtocolError, DshSdkError, JsonObject, RpcId, _object, _Rpc, _str, _text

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
_SHELL_EXIT = re.compile(r"\n\[exit code: (\d+)\]\Z", re.ASCII)
_REPLAY_STARTED = "plugin:phainon-sdk-control/tool-replay-started"
_REPLAY_COMPLETED = "plugin:phainon-sdk-control/tool-replay-completed"
_WINDOWS_ACL_STEPS = {
    "workspace and temp directory resolution", "workspace grant",
    "private temp directory creation", "temp grant materialization",
}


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


def _nonempty_text(value: Any) -> str | None:
    return value if isinstance(value, str) and value.strip() else None


def _permission(preset: str) -> PermissionState:
    for state in _PERMISSIONS.values():
        if state.preset == preset:
            return state
    raise DshProtocolError(f"DSH 返回了契约之外的权限预设：{preset}")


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
    pending_subagents: dict[str, tuple[str, str | None, str | None]] = field(default_factory=dict)
    prompt_id: str | None = None
    logged_message_id: str | None = None
    native_turn: int | None = None
    end_reason: JsonObject | None = None
    usage_by_message: dict[tuple[str, str], tuple[int, int]] = field(default_factory=dict)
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

    def start_subagent(self, source: str, parent: str, params: JsonObject) -> None:
        role = _nonempty_text(params.get("role"))
        summary = _nonempty_text(params.get("taskSummary"))
        fallback = None
        if summary is None and (call_id := _nonempty_text(params.get("callId"))):
            call = self.calls.get((parent, call_id))
            if call and call[0] in ("subagent", "subagent_fork") and isinstance(call[1], dict):
                fallback = _nonempty_text(call[1].get("description"))
        self.pending_subagents[source] = (parent, role, fallback)
        if summary is not None:
            self.announce_subagent(source, summary)

    def announce_subagent(self, source: str, label: str | None = None) -> None:
        if pending := self.pending_subagents.pop(source, None):
            parent, role, fallback = pending
            self.emit("subagent.spawned", source, subagent_id=source, parent_session_id=parent,
                      role=role, task_summary=label or fallback)

    def feed_event(self, source: str, event: JsonObject) -> None:
        kind = _str(event, "type")
        if source in self.pending_subagents:
            # 启动通知只有会话 ID；随后子会话的原生描述记录携带委派标题。
            if kind == "subagent/descriptor":
                data = _object(event.get("data"), "subagent/descriptor.data")
                if label := _nonempty_text(data.get("label")):
                    self.announce_subagent(source, label)
                return
            if kind == "turn/start":
                self.announce_subagent(source)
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
        elif kind == "assistant/message" and (not root or data["turn"] == self.native_turn):
            message = _object(data["message"], "assistant/message.message")
            if root:
                self.summary = _text(message["content"])
            self._record_usage(source, message, data.get("usage"))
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

    def _record_usage(self, source: str, message: JsonObject, raw: Any) -> None:
        if raw is None:
            return
        usage = _object(raw, "assistant/message.usage")
        input_tokens, output_tokens = usage.get("inputTokens"), usage.get("outputTokens")
        if input_tokens is None or output_tokens is None:
            return
        if (type(input_tokens) is not int or input_tokens < 0
                or type(output_tokens) is not int or output_tokens < 0):
            raise DshProtocolError("DSH assistant/message.usage 的 token 数量无效")
        key = (source, _str(message, "id"))
        self.usage_by_message[key] = (input_tokens, output_tokens)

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
        if (kind == "completed" and isinstance(self.request, WorkspaceToolReplay)
                and not self.replay_result_seen):
            raise DshProtocolError("精准重放回合缺少原生工具结算记录")
        if self.usage_by_message:
            self.emit("usage.updated",
                      input_tokens=sum(usage[0] for usage in self.usage_by_message.values()),
                      output_tokens=sum(usage[1] for usage in self.usage_by_message.values()))
        if kind == "completed":
            self.emit("turn.completed", task_id=task_id, summary=self.summary,
                      changed_files=list(self.changed_files))
        elif kind == "aborted" and _str(_object(self.end_reason.get("reason"), "abort"), "kind") == "user":
            self.emit("turn.cancelled", task_id=task_id)
        else:
            failure = self.end_reason.get("error")
            code = _str(_object(failure, "turn/end.error"), "code") if failure is not None else kind
            self.emit("turn.failed", task_id=task_id, raw_error=self.end_reason, error_code=code)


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
    for child_id in tuple(turn.pending_subagents):
        turn.announce_subagent(child_id)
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


def _consume(
    sessions: dict[str, _Session], rpc: _Rpc, children: dict[str, str], method: str,
    params: JsonObject, rpc_id: RpcId | None,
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
    session = sessions.get(root)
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
            _settle(session, turn)
    elif method == "session.delta" and source == root:
        delta_kind = _str(params, "kind")
        if delta_kind not in ("text", "reasoning"):
            raise DshProtocolError("DSH 模型增量类型无效")
        turn.emit("assistant.delta" if delta_kind == "text" else "assistant.thinking", source,
                  delta=_str(params, "delta"))
    elif method == "subagent.started":
        session.child_turns[source] = turn
        turn.descendants.add(source)
        turn.start_subagent(source, parent, params)
    elif method == "subagent.finished":
        turn.announce_subagent(source)
        session.child_turns.pop(source, None)
        turn.descendants.discard(source)
        turn.emit("subagent.completed", source, subagent_id=source, parent_session_id=parent,
                  provider=_str(params, "provider"), stop_reason=_str(params, "stopReason"),
                  ok=_str(params, "status") == "ok",
                  summary=_text(params.get("lastAssistantMessage", [])))
        _settle(session, turn)
    return None
