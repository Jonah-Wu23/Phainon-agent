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
_SCHEMA_VERSION = 5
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
_MIGRATION_V3 = """
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS conversation_usage (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id),
    total_tokens INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_turns (
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    turn_id TEXT NOT NULL,
    PRIMARY KEY (conversation_id, turn_id)
);
PRAGMA user_version = 3;
COMMIT;
"""
_MIGRATION_V4 = """
BEGIN IMMEDIATE;
CREATE TABLE memories_v4 (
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
    project_character_id TEXT GENERATED ALWAYS AS (
        CASE WHEN scope = 'project' THEN character_id ELSE '' END
    ) VIRTUAL,
    UNIQUE(scope, timeline_id, target, project_character_id, normalized_key)
);
INSERT INTO memories_v4 (memory_id, scope, timeline_id, target, normalized_key, key, content,
                         character_id, source_conversation_id, source_message_id, updated_at)
SELECT memory_id, scope, timeline_id, target, normalized_key, key, content,
       character_id, source_conversation_id, source_message_id, updated_at FROM memories;
DROP TABLE memories;
ALTER TABLE memories_v4 RENAME TO memories;
CREATE INDEX memories_context ON memories (
    scope, timeline_id, target, project_character_id, updated_at DESC
);
PRAGMA user_version = 4;
COMMIT;
"""
_MIGRATION_V5 = """
BEGIN IMMEDIATE;
CREATE TABLE memories_v5 (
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
WITH domains AS (
    SELECT memory_id, scope,
           CASE
               WHEN scope = 'character' THEN timeline_id
               WHEN timeline_id = 'v36_khaslana' THEN 'khaslana'
               WHEN timeline_id IN ('pre34', 'default', 'luofu') THEN 'shared'
               ELSE timeline_id
           END AS realm,
           target, normalized_key, key, content, character_id, source_conversation_id, source_message_id, updated_at
    FROM memories
), ranked AS (
    SELECT *, ROW_NUMBER() OVER (
        PARTITION BY scope, realm, target, normalized_key ORDER BY updated_at DESC, memory_id DESC
    ) AS priority
    FROM domains
)
INSERT INTO memories_v5 (memory_id, scope, timeline_id, target, normalized_key, key, content,
                         character_id, source_conversation_id, source_message_id, updated_at)
SELECT memory_id, scope, realm, target, normalized_key, key, content,
       character_id, source_conversation_id, source_message_id, updated_at FROM ranked WHERE priority = 1;
DROP TABLE memories;
ALTER TABLE memories_v5 RENAME TO memories;
CREATE INDEX memories_context ON memories (scope, timeline_id, target, updated_at DESC);
PRAGMA user_version = 5;
COMMIT;
"""
_MILLION = 1_000_000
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


def _memory_timeline(context: MemoryContext, scope: MemoryScope) -> str:
    return context.timeline_id if scope == 'character' else context.memory_realm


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
            version = 2
        if version == 2:
            self._db.executescript(_MIGRATION_V3)
            version = 3
        if version == 3:
            self._db.executescript(_MIGRATION_V4)
            version = 4
        if version == 4:
            self._db.executescript(_MIGRATION_V5)
        elif version != _SCHEMA_VERSION:
            self.close()
            raise ValueError(f"Unsupported SQLite schema version: {version}")

        self._db.execute(
            "CREATE TABLE IF NOT EXISTS connection_credentials ("
            "profile_id TEXT NOT NULL REFERENCES driver_profiles(id) ON DELETE CASCADE, "
            "reference TEXT NOT NULL, ciphertext BLOB NOT NULL, PRIMARY KEY (profile_id, reference))"
        )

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

    def _insert(self, table: str, conversation_id: str, data: Document) -> int:
        row = self._db.execute(
            f"INSERT INTO {table} (conversation_id, data) VALUES (?, ?) RETURNING cursor",
            (conversation_id, _encode(data)),
        ).fetchone()
        return row[0]

    def _append(self, table: str, conversation_id: str, data: Document) -> int:
        with self._db:
            return self._insert(table, conversation_id, data)

    def save_conversation(self, conversation_id: str, data: Document) -> None:
        self._save("conversations", conversation_id, data)

    def get_conversation(self, conversation_id: str) -> Document | None:
        return self._get("conversations", conversation_id)

    def list_conversations(self) -> list[Document]:
        return self._list("""
            SELECT json_set(c.data, '$.last_message_at', json_extract(m.data, '$.timestamp'))
            FROM conversations c
            LEFT JOIN messages m ON m.cursor = (
                SELECT cursor FROM messages WHERE conversation_id = c.id ORDER BY cursor DESC LIMIT 1
            )
            ORDER BY m.cursor DESC, c.rowid DESC
        """)

    def delete_conversation(self, conversation_id: str) -> bool:
        args = (conversation_id,)
        with self._db:
            self._db.execute('DELETE FROM memories WHERE source_conversation_id = ?', args)
            for table in ('messages', 'tasks', 'events', 'usage_turns', 'conversation_usage'):
                self._db.execute(f'DELETE FROM {table} WHERE conversation_id = ?', args)
            return self._db.execute('DELETE FROM conversations WHERE id = ?', args).rowcount == 1

    def append_message(self, conversation_id: str, data: Document) -> int:
        return self._append("messages", conversation_id, data)

    def set_message_embodiment(self, conversation_id: str, message_id: str, cue: Document) -> None:
        with self._db:
            self._db.execute(
                "UPDATE messages SET data = json_set(data, '$.embodiment', json(?)) "
                "WHERE conversation_id = ? AND json_extract(data, '$.message_id') = ?",
                (_encode(cue), conversation_id, message_id),
            )

    def list_messages(self, conversation_id: str) -> list[Document]:
        rows = self._message_rows(conversation_id)
        for row in rows:
            row.pop('dialogue_json', None)
        return rows

    def recent_work_results(self, conversation_id: str) -> list[str]:
        rows = self._db.execute(
            "SELECT json_extract(data, '$.payload.work_result') FROM events "
            "WHERE conversation_id = ? AND json_type(data, '$.payload.work_result') = 'text' "
            "ORDER BY cursor DESC LIMIT 2", (conversation_id,),
        ).fetchall()
        return [row[0] for row in reversed(rows)]

    def dialogue_history(self, conversation_id: str) -> list[tuple[str, str]]:
        return [
            ('assistant' if row['role'] == 'character' else row['role'], row['text'])
            for row in self._message_rows(conversation_id)
        ]

    def _message_rows(self, conversation_id: str) -> list[Document]:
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

    def append_usage_event(self, conversation_id: str, data: Document) -> Document | None:
        if "storage_cursor" in data:
            raise ValueError("storage_cursor is reserved for persisted events")
        payload = data["payload"]
        input_tokens, output_tokens = payload["input_tokens"], payload["output_tokens"]
        if any(type(count) is not int or count < 0 for count in (input_tokens, output_tokens)):
            raise ValueError("Token usage requires nonnegative integer counts")
        delta = input_tokens + output_tokens
        with self._db:
            turn = self._db.execute(
                "INSERT INTO usage_turns (conversation_id, turn_id) VALUES (?, ?) "
                "ON CONFLICT (conversation_id, turn_id) DO NOTHING RETURNING turn_id",
                (conversation_id, payload["turn_id"]),
            ).fetchone()
            if turn is None:
                return None
            total, = self._db.execute(
                "INSERT INTO conversation_usage (conversation_id, total_tokens) VALUES (?, ?) "
                "ON CONFLICT (conversation_id) DO UPDATE SET "
                "total_tokens = total_tokens + excluded.total_tokens RETURNING total_tokens",
                (conversation_id, delta),
            ).fetchone()
            previous = total - delta
            # 累计只增不减；同一事务保存本次跨过的里程碑和完整事件。
            milestones = [threshold for threshold in (100_000, 500_000)
                          if previous < threshold <= total]
            milestones.extend(range((previous // _MILLION + 1) * _MILLION, total + 1, _MILLION))
            event = {**data, "payload": {**payload, "session_total_tokens": total,
                                         "new_milestones": milestones}}
            cursor = self._insert("events", conversation_id, event)
            return {**event, "storage_cursor": cursor}

    def get_usage_total(self, conversation_id: str) -> int:
        row = self._db.execute(
            "SELECT total_tokens FROM conversation_usage WHERE conversation_id = ?",
            (conversation_id,),
        ).fetchone()
        return 0 if row is None else row[0]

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
                    'ON CONFLICT (scope, timeline_id, target, normalized_key) '
                    'DO UPDATE SET '
                    'key = excluded.key, content = excluded.content, character_id = excluded.character_id, '
                    'source_conversation_id = excluded.source_conversation_id, '
                    'source_message_id = excluded.source_message_id, updated_at = excluded.updated_at '
                    'WHERE memories.content != excluded.content '
                    f'RETURNING {_MEMORY_COLUMNS}',
                    (uuid4().hex, scope, _memory_timeline(context, scope), _memory_target(context, scope),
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
            f'SELECT {_MEMORY_COLUMNS} FROM memories WHERE scope = ? AND timeline_id = ? '
            'AND target = ? ORDER BY updated_at DESC, memory_id LIMIT ?',
            (scope, _memory_timeline(context, scope), _memory_target(context, scope), limit),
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

    def get_connection_profile(self, profile_id: str) -> tuple[Document, dict[str, bytes]] | None:
        rows = self._db.execute(
            'SELECT p.data, c.reference, c.ciphertext FROM driver_profiles AS p '
            'LEFT JOIN connection_credentials AS c ON c.profile_id = p.id WHERE p.id = ?',
            (profile_id,),
        ).fetchall()
        if not rows:
            return None
        return json.loads(rows[0][0]), {ref: blob for _, ref, blob in rows if ref is not None}

    def save_connection_profile(
        self, profile_id: str, data: Document, credentials: dict[str, bytes],
    ) -> None:
        self._db.execute('PRAGMA secure_delete = ON')
        with self._db:
            self._db.execute(
                'INSERT INTO driver_profiles (id, data) VALUES (?, ?) '
                'ON CONFLICT (id) DO UPDATE SET data = excluded.data', (profile_id, _encode(data)),
            )
            self._db.execute('DELETE FROM connection_credentials WHERE profile_id = ?', (profile_id,))
            self._db.executemany(
                'INSERT INTO connection_credentials (profile_id, reference, ciphertext) VALUES (?, ?, ?)',
                [(profile_id, ref, blob) for ref, blob in credentials.items()],
            )

    def clean_legacy_connection_pages(self, profile_id: str, marker: str) -> None:
        mode = self._db.execute('PRAGMA journal_mode').fetchone()[0]
        if mode in ('persist', 'truncate'):
            self._db.execute('PRAGMA journal_mode = DELETE')

        def checkpoint() -> None:
            if mode == 'wal' and self._db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0]:
                raise sqlite3.OperationalError('连接密钥迁移尚未清理 WAL；请关闭占用本地数据库的进程后重试。')

        checkpoint()
        self._db.execute('VACUUM')
        checkpoint()
        with self._db:
            self._db.execute('UPDATE driver_profiles SET data = json_remove(data, ?) WHERE id = ?',
                             (f'$.{marker}', profile_id))

    def list_driver_profiles(self) -> list[Document]:
        return self._list("SELECT data FROM driver_profiles ORDER BY rowid")
