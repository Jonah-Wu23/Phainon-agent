from datetime import UTC, datetime

import pytest

from phainon_agent.core.execution import ApprovalOutcome, EngineEventType, NormalizedEngineEvent
from phainon_agent.core.visual_state_machine import VisualStateMachine


def test_tool_handoff_approval_and_success_verdict_use_visual_wire_contract() -> None:
    idle = VisualStateMachine()
    discussing = idle.on_conversation("user.message")
    assert idle.pixel_state == "IDLE"
    assert discussing.pixel_state == "DISCUSSING"
    state = discussing.on_conversation("delegation.dispatched")
    assert state.pixel_state == "DELEGATING"
    for category, expected in (
        ("read", "READING"), ("write", "CODING"), ("shell", "RUNNING_CMD"), ("search", "READING")
    ):
        state = state.on_execution(
            NormalizedEngineEvent("tool.started", "turn-1", {
                "tool_call_id": category, "tool_name": category, "category": category,
                "summary": category, "args": {},
            })
        )
        assert state.pixel_state == expected
    state = request_approval(state)
    state = state.on_execution(NormalizedEngineEvent("subagent.spawned", "turn-1", {
        "subagent_id": "agent-1", "role": "review", "task_summary": "Review changes",
    }))
    assert state.pixel_event(
        conversation_id="conv-1", stream_id="boot-1", sequence=42,
        timestamp=datetime(2026, 11, 25, 13, 20, tzinfo=UTC),
    ).to_wire() == {
        "kind": "event", "channel": "visual", "event": "visual.pixel.state_changed",
        "stream_id": "boot-1", "sequence": 42, "timestamp": "2026-11-25T13:20:00.000Z",
        "payload": {
            "conversation_id": "conv-1", "pixel_state": "WAITING_APPROVAL",
            "approval": {"approval_id": "apr-1", "tool_name": "shell", "summary": "Run tests"},
            "active_subagents": ["agent-1"],
        },
    }
    state = state.on_execution(NormalizedEngineEvent("approval.resolved", "turn-1", {
        "approval_id": "apr-1", "outcome": "allowed-once",
    }))
    assert state.pixel_state == "READING"
    assert state.approval is None
    assert state.resume_state is None
    state = state.on_execution(NormalizedEngineEvent("subagent.completed", "turn-1", {
        "subagent_id": "agent-1", "ok": True, "summary": "Reviewed",
    }))
    assert state.active_subagents == ()
    state = state.on_execution(NormalizedEngineEvent("turn.completed", "turn-1", {
        "task_id": "task-1", "summary": "Updated", "changed_files": ["src/app.py"],
    }))
    assert state.pixel_state == "CELEBRATE"
    state = state.on_conversation("character.verdict.started")
    assert state.pixel_state == "VERDICT_SPEAKING"
    assert state.on_conversation("character.verdict.completed") == idle


def request_approval(state: VisualStateMachine) -> VisualStateMachine:
    return state.on_execution(NormalizedEngineEvent("approval.requested", "turn-1", {
        "approval_id": "apr-1", "call_id": "shell-1", "tool_name": "shell",
        "summary": "Run tests", "reason": "Needs permission", "command_or_path": "pytest",
    }))


@pytest.mark.parametrize("outcome", ["allowed-once", "rejected", "cancelled"])
def test_approval_resolved_restores_working_state_until_turn_ends(
    outcome: ApprovalOutcome,
) -> None:
    state = request_approval(VisualStateMachine(pixel_state="RUNNING_CMD"))
    resumed = state.on_execution(NormalizedEngineEvent("approval.resolved", "turn-1", {
        "approval_id": "apr-1", "outcome": outcome,
    }))
    assert resumed.pixel_state == "RUNNING_CMD"
    assert resumed.approval is None
    assert resumed.resume_state is None
    # 拒绝单个工具后回合仍可继续执行并正常完成。
    finished = resumed.on_execution(NormalizedEngineEvent("turn.completed", "turn-1", {
        "task_id": "task-1", "summary": "Adjusted plan", "changed_files": [],
    }))
    assert finished.pixel_state == "CELEBRATE"


def test_direct_workbench_turn_and_non_delegated_chat_transitions() -> None:
    idle = VisualStateMachine()
    # 纯聊天结束回到 IDLE。
    discussing = idle.on_conversation("user.message")
    assert discussing.on_conversation("character.turn.completed") == idle
    # 工作台直发任务经 turn.started 直接进入工作态。
    working = idle.on_execution(NormalizedEngineEvent("turn.started", "turn-2", {
        "task_id": "task-2", "driver_id": "dsh_sdk", "model": "gpt-6.2-sol",
        "permission_preset": "workspace-write",
    }))
    assert working.pixel_state == "DELEGATING"
    coding = working.on_execution(NormalizedEngineEvent("tool.started", "turn-2", {
        "tool_call_id": "w1", "tool_name": "write", "category": "write",
        "summary": "write", "args": {},
    }))
    assert coding.pixel_state == "CODING"


@pytest.mark.parametrize(("event_type", "expected"), [("turn.failed", "ERROR_ALERT"),
                                                     ("turn.cancelled", "IDLE")])
def test_terminal_events_clear_pending_visual_state(
    event_type: EngineEventType, expected: str
) -> None:
    state = request_approval(VisualStateMachine(pixel_state="RUNNING_CMD"))
    payload = {"task_id": "task-1"}
    if event_type == "turn.failed":
        payload.update(error_code="DRIVER_EXIT", raw_error="Connection closed")
    state = state.on_execution(NormalizedEngineEvent(event_type, "turn-1", payload))
    assert state.pixel_state == expected
    assert state.approval is None
    if event_type == "turn.failed":
        assert state.on_conversation("character.verdict.started").pixel_state == "VERDICT_SPEAKING"
