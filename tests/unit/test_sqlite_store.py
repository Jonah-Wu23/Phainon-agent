import os
import sqlite3
from contextlib import closing
from pathlib import Path

from phainon_agent.characters.phainon_loader import load_phainon
from phainon_agent.core.dialogue import MemoryDraft
from phainon_agent.core.dialogue_context import MemoryContext
from phainon_agent.storage.sqlite import _MIGRATION_V2, _MIGRATION_V3, _SCHEMA, SQLiteStore


def test_sqlite_reopens_session_and_resumes_event_stream(tmp_path: Path) -> None:
    database = tmp_path / "phainon.sqlite3"
    profile = load_phainon()
    session = {"conversation_id": "conv-1", "timeline_id": profile.timeline_id}
    message = {"role": "user", "content": "请检查项目。"}
    task = {"task_id": "task-1", "status": "completed"}
    bundle = {"character_id": "phainon", "theme": profile.default_theme}
    driver = {"driver_id": "dsh_sdk", "permission_preset": "workspace-write"}
    started = {"stream_id": "boot-1", "sequence": 8, "event": "turn.started"}
    completed = {"stream_id": "boot-2", "sequence": 1, "event": "turn.completed"}
    with SQLiteStore(database) as store:
        store.save_conversation("conv-1", session)
        store.append_message("conv-1", message)
        store.save_task("conv-1", "task-1", {**task, "status": "running"})
        first = store.append_event("conv-1", started)
        store.save_character_bundle("phainon", bundle)
        store.save_driver_profile("desktop", driver)
    with SQLiteStore(database) as store:
        store.save_conversation("conv-2", {"conversation_id": "conv-2"})
        store.append_event("conv-2", started)
        store.save_task("conv-1", "task-1", task)
        second = store.append_event("conv-1", completed)
        assert store.get_conversation("conv-1") == session
        assert store.list_messages("conv-1") == [message]
        assert store.list_tasks("conv-1") == [task]
        assert store.list_events("conv-1") == [
            {**started, "storage_cursor": first}, {**completed, "storage_cursor": second},
        ]
        assert store.list_events("conv-1", after=first) == [{**completed, "storage_cursor": second}]
        assert store.get_character_bundle("phainon") == bundle
        assert store.get_driver_profile("desktop") == driver


def test_v3_project_memories_keep_their_owner_and_global_memories_remain_shared(
    tmp_path: Path,
) -> None:
    database = tmp_path / "phainon.sqlite3"
    project = os.path.normcase(str(tmp_path.resolve()))
    with closing(sqlite3.connect(database)) as legacy, legacy:
        legacy.executescript(_SCHEMA + _MIGRATION_V2 + _MIGRATION_V3)
        legacy.execute("INSERT INTO conversations VALUES (?, ?)", ("conv", "{}"))
        legacy.executemany(
            "INSERT INTO memories VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                ("project-legacy", "project", "pre34", project, "build", "Build", "使用 Python",
                 "phainon", "conv", "msg-1", "2026-11-01T10:00:00+00:00"),
                ("global-legacy", "global", "pre34", "", "greeting", "Greeting", "使用中文问候",
                 "phainon", "conv", "msg-1", "2026-11-01T10:00:00+00:00"),
            ],
        )
        legacy.execute("INSERT INTO conversation_usage VALUES (?, ?)", ("conv", 100_000))
        legacy.execute("INSERT INTO usage_turns VALUES (?, ?)", ("conv", "turn-legacy"))

    phainon = MemoryContext("phainon", "pre34", tmp_path)
    imported = MemoryContext("imported", "pre34", tmp_path)
    other_timeline = MemoryContext("imported", "v36_khaslana", tmp_path)
    with SQLiteStore(database) as store:
        previous, = store.list_memories(phainon, "project")
        assert previous["memory_id"] == "project-legacy"
        assert previous["source_message_id"] == "msg-1"
        assert store.list_memories(imported, "project") == []
        assert store.list_memories(imported, "global") == store.list_memories(phainon, "global")
        draft = MemoryDraft(scope="project", key="BUILD", content="使用 Rust")
        later, = store.save_memories(imported, [draft], conversation_id="conv", message_id="msg-2")
        assert later["character_id"] == "imported"
        assert later["memory_id"] != previous["memory_id"]
        shared = MemoryDraft(scope="global", key="Greeting", content="使用自然中文问候")
        updated, = store.save_memories(imported, [shared], conversation_id="conv", message_id="msg-2")
        assert updated["memory_id"] == "global-legacy"
        assert store.get_usage_total("conv") == 100_000
        assert store.append_usage_event("conv", {"event": "usage.updated", "payload": {
            "turn_id": "turn-legacy", "input_tokens": 99_990, "output_tokens": 10,
        }}) is None
    with SQLiteStore(database) as store:
        assert store.list_memories(phainon, "project") == [previous]
        assert store.list_memories(imported, "project") == [later]
        assert store.list_memories(phainon, "global") == store.list_memories(imported, "global") == [updated]
        assert store.list_memories(other_timeline, "project") == []
        assert store.list_memories(other_timeline, "global") == []
