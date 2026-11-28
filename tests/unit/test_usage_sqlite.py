import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from phainon_agent.storage.sqlite import _MIGRATION_V2, _SCHEMA, SQLiteStore


def _usage(turn_id: str, input_tokens: int, output_tokens: int) -> dict:
    return {"event": "usage.updated", "payload": {
        "turn_id": turn_id, "input_tokens": input_tokens, "output_tokens": output_tokens,
    }}


def test_v2_usage_migration_persists_milestones_and_deduplicates_after_reopen(tmp_path: Path) -> None:
    database = tmp_path / "phainon.sqlite3"
    with closing(sqlite3.connect(database)) as legacy, legacy:
        legacy.executescript(_SCHEMA + _MIGRATION_V2)
        legacy.execute("INSERT INTO conversations VALUES (?, ?)", ("conv", '{"title":"旧会话"}'))
        legacy.execute("INSERT INTO events (conversation_id, data) VALUES (?, ?)",
                       ("conv", '{"event":"turn.completed"}'))
    first = _usage("first", 99_990, 10)
    second = _usage("second", 1_899_900, 100)
    with SQLiteStore(database) as store:
        assert store.get_conversation("conv") == {"title": "旧会话"}
        assert store.get_usage_total("conv") == 0
        recorded_first = store.append_usage_event("conv", first)
        assert recorded_first is not None
        assert recorded_first["payload"]["new_milestones"] == [100_000]
        assert store.append_usage_event("conv", first) is None
        recorded_second = store.append_usage_event("conv", second)
        assert recorded_second is not None
        assert recorded_second["payload"]["new_milestones"] == [500_000, 1_000_000, 2_000_000]
    with SQLiteStore(database) as store:
        assert store.get_usage_total("conv") == 2_000_000
        assert store.append_usage_event("conv", second) is None
        assert store.list_events("conv") == [
            {"event": "turn.completed", "storage_cursor": 1}, recorded_first, recorded_second,
        ]
        following = store.append_usage_event("conv", _usage("third", 10, 5))
        assert following is not None
        assert following["payload"]["session_total_tokens"] == 2_000_015
        assert following["payload"]["new_milestones"] == []


def test_usage_event_failure_leaves_turn_and_milestone_available_for_retry(tmp_path: Path) -> None:
    with SQLiteStore(tmp_path / "phainon.sqlite3") as store:
        store.save_conversation("conv", {"conversation_id": "conv"})
        event = _usage("turn", 99_999, 1)
        with pytest.raises(ValueError, match="Out of range float values"):
            store.append_usage_event("conv", {**event, "timestamp": float("nan")})
        assert store.get_usage_total("conv") == 0
        assert store.list_events("conv") == []
        recorded = store.append_usage_event("conv", event)
        assert recorded is not None
        assert recorded["payload"]["new_milestones"] == [100_000]
