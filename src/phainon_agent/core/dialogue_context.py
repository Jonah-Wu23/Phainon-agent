import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Protocol, TypedDict

from phainon_agent.characters.phainon_loader import PhainonProfile, WorldbookEntry
from phainon_agent.characters.worldbook_keys import entry_matches
from phainon_agent.core.dialogue import DialogueMessage, MemoryDraft, MemoryScope
from phainon_agent.core.execution import PermissionPreset

@dataclass(frozen=True, slots=True)
class MemoryContext:
    character_id: str
    timeline_id: str
    project: Path


class StoredMemory(TypedDict):
    memory_id: str
    scope: MemoryScope
    key: str
    content: str
    character_id: str
    timeline_id: str
    source_conversation_id: str
    source_message_id: str
    updated_at: str


class MemoryStore(Protocol):
    def save_memories(
        self, context: MemoryContext, drafts: Sequence[MemoryDraft], *,
        conversation_id: str, message_id: str,
    ) -> list[StoredMemory]: ...

    def list_memories(
        self, context: MemoryContext, scope: MemoryScope, *, limit: int = 8,
    ) -> list[StoredMemory]: ...


def _worldbook(profile: PhainonProfile, recent: Sequence[DialogueMessage]) -> list[dict[str, str]]:
    # 倒序检索当前消息与最近数轮；关键词来自角色世界书的显式触发条件。
    texts = [text.casefold() for role, text in reversed(recent) if role in ('user', 'assistant')][:7]
    entries = [(entry, tuple(key.casefold() for key in entry.keys if key))
               for book in profile.worldbooks for entry in book.entries]
    result: list[dict[str, str]] = []
    seen: set[str] = set()
    budget = 1800
    for text in texts:
        for entry, keys in entries:
            if entry.id in seen or not any(key in text for key in keys):
                continue
            size = len(entry.title) + len(entry.content)
            if size <= budget:
                result.append({'title': entry.title, 'content': entry.content})
                seen.add(entry.id)
                budget -= size
                if len(result) == 5:
                    return result
    return result


def card_worldbook(profile: PhainonProfile, history: Sequence[DialogueMessage]) -> list[WorldbookEntry]:
    texts = [content for role, content in history if role in ('user', 'assistant')]
    selected = []
    for book in profile.worldbooks:
        depth = 7 if book.scan_depth is None else max(0, book.scan_depth)
        text = '\n'.join(texts[-depth:]) if depth else ''
        selected.extend(entry for entry in book.entries if entry_matches(entry, text))
    return sorted(selected, key=lambda entry: entry.insertion_order)


def _memory_records(store: MemoryStore | None, context: MemoryContext) -> list[dict[str, str]]:
    if store is None:
        return []
    picked: list[dict[str, str]] = []
    for scope in ('project', 'character', 'global'):
        budget = 1000
        for entry in store.list_memories(context, scope, limit=4):
            size = len(entry['key']) + len(entry['content'])
            if size <= budget:
                picked.append({'scope': scope, 'key': entry['key'], 'content': entry['content']})
                budget -= size
    return picked


def context_message(
    profile: PhainonProfile, history: Sequence[DialogueMessage], memory_context: MemoryContext,
    preset: PermissionPreset, store: MemoryStore | None,
) -> str:
    project = memory_context.project.resolve()
    context = {
        'runtime': {
            'project_name': project.name or project.anchor,
            'workspace': str(project),
            'local_datetime': datetime.now().astimezone().isoformat(timespec='seconds'),
            'permission_preset': preset,
        },
        'worldbook': _worldbook(profile, history) if profile.character_id == 'phainon' else [],
        'memory': _memory_records(store, memory_context),
    }
    return ('此刻的工作区、相关见闻和你记得的事：\n'
            + json.dumps(context, ensure_ascii=False))
