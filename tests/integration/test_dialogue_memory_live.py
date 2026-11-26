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


async def test_real_character_model_saves_and_recalls_across_sqlite_restart(tmp_path: Path) -> None:
    route = ModelSelection('codex-chatgpt', 'gpt-6.2-sol', 'medium')
    database = tmp_path / 'memory.sqlite3'
    marker = f'Rill-{uuid4().hex[:10]}'
    events = []

    async def emit(event, payload):
        events.append((event, payload))

    async def send(conversation_id, text):
        with SQLiteStore(database) as store:
            store.save_conversation(conversation_id, {'conversation_id': conversation_id})
            role = DshBridgeDialogueModel(route)
            orch = Orchestrator(role, DshSdkDriver(), memory_store=store)
            try:
                await orch.send(ConversationContext(conversation_id, ProjectRef(tmp_path)), text, emit)
            finally:
                await orch.aclose()

    await send('original', f'请长期记得我在这个项目把试验分支称为 {marker}。'
                           '把这个固定称呼存入 project 范围的记忆，后续新会话也会用。')
    assert any(event == 'memory.saved' and item['scope'] == 'project' and marker in item['content']
               for event, item in events)
    events.clear()
    await send('new', '我一直用什么称呼指代这个项目里的试验分支？请直接告诉我那个称呼。')
    assert any(event == 'character.completed' and marker in item['text'] for event, item in events)
    with SQLiteStore(database) as store:
        entries = store.list_memories(MemoryContext('phainon', 'pre34', tmp_path), 'project')
        assert any(entry['source_conversation_id'] == 'original' for entry in entries)
