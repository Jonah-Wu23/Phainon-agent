from pathlib import Path

from phainon_agent.core.execution import EngineSessionRef, ModelSelection, TaskRequest
from phainon_agent.drivers.execution.dsh_turn import _permission, _Turn


def _start_turn(path: Path) -> _Turn:
    ref = EngineSessionRef("dsh_sdk", "root", path, ModelSelection("provider", "model"))
    turn = _Turn(ref, _permission("workspace-write"), TaskRequest("task", "turn", "检查项目"))
    turn.prompt_id = "prompt"
    turn.feed_event("root", {"type": "turn/start", "data": {"turn": 7}})
    turn.feed_event("root", {"type": "user/message", "data": {
        "id": "prompt", "source": {"kind": "user"},
    }})
    return turn


def _settle_turn(turn: _Turn) -> list:
    turn.feed_event("root", {"type": "turn/end", "data": {
        "turn": 7, "reason": {"kind": "completed"},
    }})
    turn.finish()
    return [turn.events.get_nowait() for _ in range(turn.events.qsize())]


def test_dsh_counts_native_assistant_messages_once_per_execution_turn(tmp_path: Path) -> None:
    turn = _start_turn(tmp_path)
    first = {"type": "assistant/message", "data": {
        "turn": 7, "step": 1, "message": {"id": "first", "content": []},
        "usage": {"inputTokens": 120, "outputTokens": 4, "cacheReadTokens": 60},
    }}
    turn.feed_event("root", first)
    turn.feed_event("root", first)
    turn.feed_event("child", {"type": "assistant/message", "data": {
        "turn": 1, "step": 1, "message": {"id": "first", "content": []},
        "usage": {"inputTokens": 30, "outputTokens": 3},
    }})
    turn.feed_event("root", {"type": "assistant/message", "data": {
        "turn": 7, "step": 2, "message": {"id": "last", "content": []},
        "usage": {"inputTokens": 130, "outputTokens": 8},
    }})
    events = _settle_turn(turn)
    assert [event.event_type for event in events] == ["turn.started", "usage.updated", "turn.completed"]
    assert events[1].turn_id == "turn"
    assert events[1].payload == {
        "engine_session_id": "root", "native_turn": 7, "input_tokens": 280, "output_tokens": 15,
    }


def test_dsh_omits_usage_update_when_provider_reports_no_usage(tmp_path: Path) -> None:
    turn = _start_turn(tmp_path)
    turn.feed_event("root", {"type": "assistant/message", "data": {
        "turn": 7, "step": 1, "message": {"id": "answer", "content": []},
    }})
    assert [event.event_type for event in _settle_turn(turn)] == ["turn.started", "turn.completed"]
