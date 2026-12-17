import os
from pathlib import Path
from uuid import uuid4

import pytest

from phainon_agent.core.dialogue_context import MemoryContext
from phainon_agent.core.execution import ModelSelection, ProjectRef
from phainon_agent.core.orchestrator import ConversationContext, Orchestrator
from phainon_agent.drivers.dialogue.dsh_bridge import DshBridgeDialogueModel
from phainon_agent.drivers.execution.dsh_sdk import DshSdkDriver
from phainon_agent.storage.sqlite import SQLiteStore

pytestmark = [
    pytest.mark.live_dsh,
    pytest.mark.skipif(os.getenv('PHAINON_LIVE_MEMORY_TEST') != '1', reason='需真实已登录的 DSH 订阅线路'),
]


async def test_real_character_model_shares_project_memory_across_roles_and_sqlite_restart(tmp_path: Path) -> None:
    route = ModelSelection('codex-chatgpt', 'gpt-6.2-sol', 'medium')
    database = tmp_path / 'memory.sqlite3'
    marker = f'Rill-{uuid4().hex[:10]}'
    events = []

    async def emit(event, payload):
        events.append((event, payload))

    async def send(conversation_id, character_id, timeline_id, text):
        with SQLiteStore(database) as store:
            store.save_conversation(conversation_id, {'conversation_id': conversation_id})
            role = DshBridgeDialogueModel(route)
            orch = Orchestrator(role, DshSdkDriver(), memory_store=store)
            try:
                context = ConversationContext(conversation_id, ProjectRef(tmp_path), timeline_id, character_id=character_id)
                await orch.send(context, text, emit)
            finally:
                await orch.aclose()

    await send('original', 'phainon', 'pre34', f'请长期记得我在这个项目把试验分支称为 {marker}。'
                                            '把这个固定称呼存入 project 范围的记忆，后续新会话也会用。')
    assert any(event == 'memory.saved' and item['scope'] == 'project' and marker in item['content']
               for event, item in events)
    events.clear()
    await send('new', 'jingyuan', 'luofu', '我一直用什么称呼指代这个项目里的试验分支？请直接告诉我那个称呼。')
    assert any(event == 'character.completed' and marker in item['text'] for event, item in events)
    with SQLiteStore(database) as store:
        entries = store.list_memories(MemoryContext('phainon', 'pre34', tmp_path), 'project')
        assert any(entry['source_conversation_id'] == 'original' for entry in entries)


async def test_two_quick_messages_recall_previous_reply(tmp_path: Path) -> None:
    import asyncio

    from phainon_agent.backend.sidecar import Sidecar

    with SQLiteStore(tmp_path / 'messages.sqlite3') as store:
        app = Sidecar(store, lambda _: None, tmp_path / 'library')
        app.connections.save_settings({'dialogue': {'channel': 'dsh_subscription',
                                       'provider': 'codex-chatgpt', 'model': 'gpt-6.2-sol'}})
        ctx_id = app.open({'project_path': str(tmp_path)})['conversation_id']
        ctx = app.contexts[ctx_id]
        marker = uuid4().hex[:12]
        try:
            await app.enqueue(ctx, f'这是口头传话游戏。请原样说出暗号 {marker}，然后等我下一句话。')
            await app.enqueue(ctx, '请重复你上一句话里的暗号。')
            await asyncio.wait_for(asyncio.gather(*app.tasks[ctx_id].values()), 200)
            messages = store.list_messages(ctx_id)
            assert [m['role'] for m in messages] == ['user', 'character', 'user', 'character']
            assert all(marker in m['text'] for m in messages if m['role'] == 'character')
        finally:
            await app.connections.aclose()
