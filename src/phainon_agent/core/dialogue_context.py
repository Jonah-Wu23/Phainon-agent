from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Protocol, TypedDict

from phainon_agent.characters.phainon_loader import CharacterProfile, WorldbookEntry
from phainon_agent.characters.registry import REGISTRY
from phainon_agent.characters.worldbook_keys import entry_matches
from phainon_agent.core.dialogue import DialogueMessage, MemoryDraft, MemoryScope

@dataclass(frozen=True, slots=True)
class MemoryContext:
    character_id: str
    timeline_id: str
    project: Path
    memory_realm: str = "shared"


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
    def recent_work_results(self, conversation_id: str) -> list[str]: ...

    def save_memories(
        self, context: MemoryContext, drafts: Sequence[MemoryDraft], *,
        conversation_id: str, message_id: str,
    ) -> list[StoredMemory]: ...

    def list_memories(
        self, context: MemoryContext, scope: MemoryScope, *, limit: int = 8,
    ) -> list[StoredMemory]: ...


def _worldbook(profile: CharacterProfile, recent: Sequence[DialogueMessage]) -> list[dict[str, str]]:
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


def card_worldbook(profile: CharacterProfile, history: Sequence[DialogueMessage]) -> list[WorldbookEntry]:
    texts = [content for role, content in history if role in ('user', 'assistant')]
    selected = []
    for book in profile.worldbooks:
        depth = 7 if book.scan_depth is None else max(0, book.scan_depth)
        text = '\n'.join(texts[-depth:]) if depth else ''
        selected.extend(entry for entry in book.entries if entry_matches(entry, text))
    return sorted(selected, key=lambda entry: entry.insertion_order)


def _memory_records(
    store: MemoryStore | None, context: MemoryContext, character_name: Callable[[str], str],
) -> list[str]:
    if store is None:
        return []
    picked: list[str] = []
    for scope in ('project', 'character', 'global'):
        budget = 1000
        for entry in store.list_memories(context, scope, limit=4):
            size = len(entry['key']) + len(entry['content'])
            if size <= budget:
                content = entry['content']
                if scope == 'project':
                    content = f"{character_name(entry['character_id'])}记下：{content}"
                picked.append(content)
                budget -= size
    return picked


def context_message(
    profile: CharacterProfile, history: Sequence[DialogueMessage], memory_context: MemoryContext,
    store: MemoryStore | None, *, conversation_id: str | None = None,
    character_name: Callable[[str], str] | None = None,
) -> str:
    now = datetime.now().astimezone()
    project = memory_context.project.resolve().name or '当前项目'
    date = f'{now.year:04d}年{now.month:02d}月{now.day:02d}日'
    parts = [f'你们正在聊的项目是「{project}」。当地时间是{date} {now:%H:%M}。']
    if store is not None and conversation_id is not None:
        if results := store.recent_work_results(conversation_id):
            parts.append('最近的工作笺，从早到晚：' + ''.join(results))
    if profile.builtin:
        for entry in _worldbook(profile, history):
            parts.append(f"{entry['title']}：{entry['content']}")
    def builtin_name(character_id: str) -> str:
        pack = REGISTRY.builtins.get(character_id)
        return pack.name if pack else character_id

    memories = _memory_records(store, memory_context, character_name or builtin_name)
    if memories:
        parts.append('你还记得：' + '\n'.join(memories))
    return '\n'.join(parts)
