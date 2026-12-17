import os
import sqlite3
from contextlib import closing
from pathlib import Path

from phainon_agent.characters.phainon_loader import load_phainon
from phainon_agent.characters.registry import REGISTRY
from phainon_agent.core.dialogue import MemoryDraft
from phainon_agent.core.dialogue_context import MemoryContext, context_message
from phainon_agent.storage.sqlite import _MIGRATION_V2, _MIGRATION_V3, _MIGRATION_V4, _SCHEMA, SQLiteStore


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


def test_v4_migration_keeps_latest_memory_between_roles_and_seals_private_realm(
    tmp_path: Path,
) -> None:
    database = tmp_path / "phainon.sqlite3"
    project = os.path.normcase(str(tmp_path.resolve()))
    with closing(sqlite3.connect(database)) as legacy, legacy:
        legacy.executescript(_SCHEMA + _MIGRATION_V2 + _MIGRATION_V3 + _MIGRATION_V4)
        legacy.execute("INSERT INTO conversations VALUES (?, ?)", ("conv", "{}"))
        legacy.executemany(
            "INSERT INTO memories (memory_id, scope, timeline_id, target, normalized_key, key, content,"
            " character_id, source_conversation_id, source_message_id, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                ("project-legacy", "project", "pre34", project, "build", "Build", "使用 Python",
                 "phainon", "conv", "msg-1", "2026-11-01T10:00:00+00:00"),
                ("project-newer", "project", "default", project, "build", "Build", "使用 PyInstaller",
                 "imported", "conv", "msg-2", "2026-11-02T10:00:00+00:00"),
                ("global-legacy", "global", "pre34", "", "greeting", "Greeting", "使用中文问候",
                 "phainon", "conv", "msg-1", "2026-11-01T10:00:00+00:00"),
                ("sealed", "project", "v36_khaslana", project, "build", "Build", "独立计划",
                 "phainon", "conv", "msg-3", "2026-11-03T10:00:00+00:00"),
                ("personal", "character", "pre34", "phainon", "private", "Private", "私人约定",
                 "phainon", "conv", "msg-1", "2026-11-01T10:00:00+00:00"),
            ],
        )
        legacy.execute("INSERT INTO conversation_usage VALUES (?, ?)", ("conv", 100_000))
        legacy.execute("INSERT INTO usage_turns VALUES (?, ?)", ("conv", "turn-legacy"))

    phainon = MemoryContext("phainon", "pre34", tmp_path)
    imported = MemoryContext("imported", "default", tmp_path)
    jingyuan = REGISTRY.resolve_character("jingyuan")
    jingyuan_context = MemoryContext(jingyuan.character_id, jingyuan.timeline_id, tmp_path, jingyuan.memory_realm)
    sealed = MemoryContext("phainon", "v36_khaslana", tmp_path, "khaslana")
    with SQLiteStore(database) as store:
        previous, = store.list_memories(phainon, "project")
        assert previous["memory_id"] == "project-newer"
        assert previous["source_message_id"] == "msg-2"
        assert previous["content"] == "使用 PyInstaller"
        assert store.list_memories(imported, "project") == [previous]
        assert store.list_memories(imported, "global") == store.list_memories(phainon, "global")
        draft = MemoryDraft(scope="project", key="BUILD", content="使用 Rust")
        later, = store.save_memories(phainon, [draft], conversation_id="conv", message_id="msg-4")
        assert later["character_id"] == "phainon"
        assert later["memory_id"] == previous["memory_id"]
        shared = MemoryDraft(scope="global", key="Greeting", content="使用自然中文问候")
        updated, = store.save_memories(imported, [shared], conversation_id="conv", message_id="msg-2")
        assert updated["memory_id"] == "global-legacy"
        assert store.get_usage_total("conv") == 100_000
        assert store.append_usage_event("conv", {"event": "usage.updated", "payload": {
            "turn_id": "turn-legacy", "input_tokens": 99_990, "output_tokens": 10,
        }}) is None
    with SQLiteStore(database) as store:
        assert store.list_memories(phainon, "project") == [later]
        assert store.list_memories(imported, "project") == [later]
        assert store.list_memories(phainon, "global") == store.list_memories(imported, "global") == [updated]
        assert [item["content"] for item in store.list_memories(sealed, "project")] == ["独立计划"]
        assert store.list_memories(sealed, "global") == []
        assert [item["content"] for item in store.list_memories(phainon, "character")] == ["私人约定"]
        prompt = context_message(jingyuan, [], jingyuan_context, store)
        assert "白厄记下：使用 Rust" in prompt
        assert "私人约定" not in prompt
        assert "独立计划" not in prompt
