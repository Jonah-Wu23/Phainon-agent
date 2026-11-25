import json
import sqlite3
from pathlib import Path
from typing import Any

Document = dict[str, Any]
_SCHEMA_VERSION = 1
_SCHEMA = """
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
    cursor INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id), data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
    cursor INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id), data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS character_bundles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS driver_profiles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation_id, cursor);
CREATE INDEX IF NOT EXISTS tasks_conversation ON tasks (conversation_id);
CREATE INDEX IF NOT EXISTS events_conversation ON events (conversation_id, cursor);
PRAGMA user_version = 1;
COMMIT;
"""


def _encode(data: Document) -> str:
    return json.dumps(data, ensure_ascii=False, allow_nan=False)


class SQLiteStore:
    def __init__(self, database: Path) -> None:
        database = Path(database)
        database.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(database)
        self._db.execute("PRAGMA foreign_keys = ON")
        version = self._db.execute("PRAGMA user_version").fetchone()[0]
        if version == 0:
            self._db.executescript(_SCHEMA)
        elif version != _SCHEMA_VERSION:
            self.close()
            raise ValueError(f"Unsupported SQLite schema version: {version}")

    def close(self) -> None:
        self._db.close()

    def __enter__(self) -> "SQLiteStore":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def _save(self, table: str, key: str, data: Document) -> None:
        with self._db:
            self._db.execute(
                f"INSERT INTO {table} (id, data) VALUES (?, ?) "
                "ON CONFLICT (id) DO UPDATE SET data = excluded.data",
                (key, _encode(data)),
            )

    def _get(self, table: str, key: str) -> Document | None:
        row = self._db.execute(f"SELECT data FROM {table} WHERE id = ?", (key,)).fetchone()
        return None if row is None else json.loads(row[0])

    def _list(self, query: str, params: tuple = ()) -> list[Document]:
        return [json.loads(data) for (data,) in self._db.execute(query, params)]

    def _append(self, table: str, conversation_id: str, data: Document) -> int:
        with self._db:
            row = self._db.execute(
                f"INSERT INTO {table} (conversation_id, data) VALUES (?, ?) RETURNING cursor",
                (conversation_id, _encode(data)),
            ).fetchone()
            return row[0]

    def save_conversation(self, conversation_id: str, data: Document) -> None:
        self._save("conversations", conversation_id, data)

    def get_conversation(self, conversation_id: str) -> Document | None:
        return self._get("conversations", conversation_id)

    def list_conversations(self) -> list[Document]:
        return self._list("SELECT data FROM conversations ORDER BY rowid")

    def append_message(self, conversation_id: str, data: Document) -> int:
        return self._append("messages", conversation_id, data)

    def list_messages(self, conversation_id: str) -> list[Document]:
        return self._list(
            "SELECT data FROM messages WHERE conversation_id = ? ORDER BY cursor",
            (conversation_id,),
        )

    def save_task(self, conversation_id: str, task_id: str, data: Document) -> None:
        with self._db:
            self._db.execute(
                "INSERT INTO tasks (id, conversation_id, data) VALUES (?, ?, ?) "
                "ON CONFLICT (id) DO UPDATE SET data = excluded.data, "
                "conversation_id = excluded.conversation_id",
                (task_id, conversation_id, _encode(data)),
            )

    def get_task(self, task_id: str) -> Document | None:
        return self._get("tasks", task_id)

    def list_tasks(self, conversation_id: str) -> list[Document]:
        return self._list(
            "SELECT data FROM tasks WHERE conversation_id = ? ORDER BY rowid", (conversation_id,)
        )

    def append_event(self, conversation_id: str, data: Document) -> int:
        if "storage_cursor" in data:
            raise ValueError("storage_cursor is reserved for persisted events")
        return self._append("events", conversation_id, data)

    def list_events(self, conversation_id: str, *, after: int = 0) -> list[Document]:
        rows = self._db.execute(
            "SELECT cursor, data FROM events WHERE conversation_id = ? AND cursor > ? ORDER BY cursor",
            (conversation_id, after),
        )
        return [{**json.loads(data), "storage_cursor": cursor} for cursor, data in rows]

    def save_character_bundle(self, character_id: str, data: Document) -> None:
        self._save("character_bundles", character_id, data)

    def get_character_bundle(self, character_id: str) -> Document | None:
        return self._get("character_bundles", character_id)

    def list_character_bundles(self) -> list[Document]:
        return self._list("SELECT data FROM character_bundles ORDER BY rowid")

    def save_driver_profile(self, profile_id: str, data: Document) -> None:
        self._save("driver_profiles", profile_id, data)

    def get_driver_profile(self, profile_id: str) -> Document | None:
        return self._get("driver_profiles", profile_id)

    def list_driver_profiles(self) -> list[Document]:
        return self._list("SELECT data FROM driver_profiles ORDER BY rowid")
