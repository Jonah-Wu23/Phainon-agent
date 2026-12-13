from dataclasses import asdict

from .dsh_rpc import JsonObject, RpcId, _object, _Rpc, _str, _text
from .dsh_turn import _permission, _root_frame, _Session, _settle


def _consume(
    sessions: dict[str, _Session], rpc: _Rpc, children: dict[str, str], method: str,
    params: JsonObject, rpc_id: RpcId | None,
) -> JsonObject | None:
    if rpc_id is not None and method != "approval/request":
        return {"error": {"code": -32601, "message": "Unsupported SDK host request"}}
    if method in ("subagent.started", "subagent.finished"):
        parent = _str(params, "parentSessionId")
        source = _str(params, "childSessionId")
        if method == "subagent.started":
            root = children.get(parent, parent)
            children[source] = root
        else:
            root = children.pop(source, source)
    elif method in ("session.event", "session.delta", "session.claimed", "approval/request"):
        source = _str(params, "sessionId")
        root = children.get(source, source)
    else:
        return None
    session = sessions.get(root)
    if session is None or session.rpc is not rpc:
        return {"result": {"outcome": "cancelled"}} if rpc_id is not None else None
    event = _object(params.get("event"), "session.event") if method == "session.event" else None
    if source == root and event is not None and event.get("type") == "permission/preset":
        session.state = _permission(_str(event["data"], "preset"))
        if session.native is not None:
            session.native.emit("permission.changed", root, **asdict(session.state))
    if source == root and method in ("session.event", "session.delta", "session.claimed"):
        _root_frame(session, method, event if event is not None else params)
        return None
    turn = session.native if source == root else session.child_turns.get(source)
    if method == "subagent.started":
        turn = session.native if parent == root else session.child_turns.get(parent)
    if turn is None:
        # 孤立审批保持关闭。
        return {"result": {"outcome": "cancelled"}} if rpc_id is not None else None
    if rpc_id is not None:
        turn.approve(source, rpc_id, params)
    elif event is not None:
        turn.feed_event(source, event)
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
