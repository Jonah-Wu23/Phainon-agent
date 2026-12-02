import asyncio
from pathlib import Path

import pytest

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.core.dialogue import MemoryDraft
from phainon_agent.core.dialogue_context import MemoryContext
from phainon_agent.storage.sqlite import SQLiteStore


@pytest.mark.asyncio
async def test_delete_unopened_history_removes_only_selected_conversation(tmp_path: Path):
    project = tmp_path / 'project'
    project.mkdir()
    document = project / 'notes.md'
    document.write_text('保留项目文件', encoding='utf-8')
    context = MemoryContext('phainon', 'pre34', project.resolve())
    with SQLiteStore(tmp_path / 'conversations.sqlite3') as store:
        previous = Sidecar(store, lambda _: None, tmp_path)
        ids = []
        for key in ('删除记忆', '保留记忆'):
            opened = await previous.dispatch('conversation.open', {'project_path': str(project)})
            cid = opened['conversation_id']
            ids.append(cid)
            store.append_message(cid, {'message_id': cid, 'role': 'user', 'text': key})
            store.save_task(cid, cid, {'label': key})
            store.append_usage_event(cid, {'event': 'execution.usage', 'payload': {
                'turn_id': cid, 'input_tokens': 8, 'output_tokens': 3,
            }})
            store.save_memories(context, [MemoryDraft(scope='project', key=key, content=key)],
                                conversation_id=cid, message_id=cid)
        deleted, kept = ids
        app = Sidecar(store, lambda _: None, tmp_path)
        assert not app.contexts
        assert await app.dispatch('conversation.delete', {'conversation_id': deleted}) == {'deleted': True}
        assert [row['conversation_id'] for row in store.list_conversations()] == [kept]
        assert store.list_messages(deleted) == store.list_tasks(deleted) == store.list_events(deleted) == []
        assert store.get_usage_total(deleted) == 0
        assert store.list_messages(kept) and store.list_tasks(kept) and store.list_events(kept)
        assert store.get_usage_total(kept) == 11
        assert [row['source_conversation_id'] for row in store.list_memories(context, 'project')] == [kept]
    assert document.read_text(encoding='utf-8') == '保留项目文件'


@pytest.mark.asyncio
async def test_delete_running_conversation_waits_for_turn(tmp_path: Path):
    with SQLiteStore(tmp_path / 'conversations.sqlite3') as store:
        app = Sidecar(store, lambda _: None, tmp_path)
        opened = await app.dispatch('conversation.open', {'project_path': str(tmp_path)})
        cid = opened['conversation_id']
        release = asyncio.Event()

        async def work(context, *, emit):
            await release.wait()

        app.turn_tasks.start(app.contexts[cid], None, work)
        task = app.tasks[cid][None]
        try:
            with pytest.raises(ValueError, match='结束后再删除'):
                await app.dispatch('conversation.delete', {'conversation_id': cid})
            assert store.get_conversation(cid) is not None
        finally:
            release.set()
            await task
        assert await app.dispatch('conversation.delete', {'conversation_id': cid}) == {'deleted': True}
        assert cid not in app.contexts
