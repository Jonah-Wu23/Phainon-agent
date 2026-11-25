from pathlib import Path

from phainon_agent.characters.phainon_loader import load_phainon
from phainon_agent.storage.sqlite import SQLiteStore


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
