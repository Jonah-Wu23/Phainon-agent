import json
import os
import sqlite3
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

from phainon_agent.core.dialogue import MemoryDraft, MemoryScope
from phainon_agent.core.dialogue_context import MemoryContext, StoredMemory

Document = dict[str, Any]
_SCHEMA_VERSION = 2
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
_MIGRATION_V2 = """
BEGIN IMMEDIATE;
CREATE TABLE memories (
    memory_id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK(scope IN ('character', 'project', 'global')),
    timeline_id TEXT NOT NULL,
    target TEXT NOT NULL,
    normalized_key TEXT NOT NULL,
    key TEXT NOT NULL,
    content TEXT NOT NULL,
    character_id TEXT NOT NULL,
    source_conversation_id TEXT NOT NULL REFERENCES conversations(id),
    source_message_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(scope, timeline_id, target, normalized_key)
);
CREATE INDEX memories_context ON memories (scope, timeline_id, target, updated_at DESC);
PRAGMA user_version = 2;
COMMIT;
"""
_MEMORY_FIELDS = (
    'memory_id', 'scope', 'key', 'content', 'character_id', 'timeline_id',
    'source_conversation_id', 'source_message_id', 'updated_at',
)
_MEMORY_COLUMNS = ', '.join(_MEMORY_FIELDS)


def _memory_target(context: MemoryContext, scope: MemoryScope) -> str:
    match scope:
        case 'character':
            return context.character_id
        case 'project':
            return os.path.normcase(str(context.project.resolve()))
        case 'global':
            return ''
    raise ValueError(f'Unsupported memory scope: {scope}')


def _memory_record(row: tuple) -> StoredMemory:
    return cast(StoredMemory, dict(zip(_MEMORY_FIELDS, row, strict=True)))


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
            version = 1
        if version == 1:
            self._db.executescript(_MIGRATION_V2)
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

    def save_memories(
        self, context: MemoryContext, drafts: Sequence[MemoryDraft], *,
        conversation_id: str, message_id: str,
    ) -> list[StoredMemory]:
        records = []
        now = datetime.now(UTC).isoformat(timespec='microseconds')
        unique = {(draft.scope, draft.key.casefold()): draft for draft in drafts}
        with self._db:
            for (scope, normalized_key), draft in unique.items():
                row = self._db.execute(
                    'INSERT INTO memories (memory_id, scope, timeline_id, target, normalized_key, key, '
                    'content, character_id, source_conversation_id, source_message_id, updated_at) '
                    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
                    'ON CONFLICT (scope, timeline_id, target, normalized_key) DO UPDATE SET '
                    'key = excluded.key, content = excluded.content, character_id = excluded.character_id, '
                    'source_conversation_id = excluded.source_conversation_id, '
                    'source_message_id = excluded.source_message_id, updated_at = excluded.updated_at '
                    'WHERE memories.content != excluded.content '
                    f'RETURNING {_MEMORY_COLUMNS}',
                    (uuid4().hex, scope, context.timeline_id, _memory_target(context, scope),
                     normalized_key, draft.key, draft.content, context.character_id,
                     conversation_id, message_id, now),
                ).fetchone()
                if row is not None:
                    records.append(_memory_record(row))
        return records

    def list_memories(
        self, context: MemoryContext, scope: MemoryScope, *, limit: int = 8,
    ) -> list[StoredMemory]:
        rows = self._db.execute(
            f'SELECT {_MEMORY_COLUMNS} FROM memories WHERE scope = ? AND timeline_id = ? AND target = ? '
            'ORDER BY updated_at DESC, memory_id LIMIT ?',
            (scope, context.timeline_id, _memory_target(context, scope), limit),
        )
        return [_memory_record(row) for row in rows]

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
