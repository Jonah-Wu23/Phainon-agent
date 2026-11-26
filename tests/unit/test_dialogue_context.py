import json
import sqlite3
from datetime import datetime
from pathlib import Path

from phainon_agent.characters.phainon_loader import load_phainon
from phainon_agent.core.dialogue import MemoryDraft
from phainon_agent.core.dialogue_context import MemoryContext, context_message
from phainon_agent.core.execution import ProjectRef
from phainon_agent.core.orchestrator import ConversationContext, Orchestrator
from phainon_agent.drivers.dialogue.dsh_bridge import DshBridgeDialogueModel
from phainon_agent.drivers.execution.dsh_sdk import DshSdkDriver
from phainon_agent.storage.sqlite import _SCHEMA, SQLiteStore


def test_v1_migration_preserves_rows_and_scopes_model_memories(tmp_path: Path) -> None:
    database = tmp_path / 'phainon.sqlite3'
    snapshot = {'conversation_id': 'original', 'timeline_id': 'pre34', 'project_path': str(tmp_path)}
    with sqlite3.connect(database) as legacy:
        legacy.executescript(_SCHEMA)
        legacy.execute('INSERT INTO conversations VALUES (?,?)', ('original', json.dumps(snapshot)))
        old_event = {'event': 'user.message', 'sequence': 9}
        legacy.execute('INSERT INTO events VALUES (17,?,?)', ('original', json.dumps(old_event)))
        legacy.execute('INSERT INTO messages VALUES (21,?,?)', ('original', '{"role":"user"}'))
        legacy.execute('INSERT INTO tasks VALUES (?,?,?)', ('old-task', 'original', '{"done":true}'))
        legacy.execute('INSERT INTO character_bundles VALUES (?,?)', ('old-card', '{"imported":true}'))
        legacy.execute('INSERT INTO driver_profiles VALUES (?,?)', ('old-driver', '{"sdk":true}'))
    context = MemoryContext('phainon', 'pre34', tmp_path)
    drafts = [MemoryDraft(scope=scope, key='Output preference', content='Prefer short reports.')
              for scope in ('character', 'project', 'global')]
    with SQLiteStore(database) as store:
        assert store.get_conversation('original') == snapshot
        assert store.list_events('original') == [{**old_event, 'storage_cursor': 17}]
        assert store.list_messages('original') == [{'role': 'user'}]
        assert store.get_task('old-task') == {'done': True}
        assert store.get_character_bundle('old-card') == {'imported': True}
        assert store.get_driver_profile('old-driver') == {'sdk': True}
        assert store.append_event('original', old_event) == 18
        saved = store.save_memories(context, drafts, conversation_id='original', message_id='m1')
        assert len(saved) == 3
        assert not store.save_memories(context, drafts, conversation_id='original', message_id='m1')
    with sqlite3.connect(database) as upgraded:
        assert upgraded.execute('PRAGMA user_version').fetchone() == (2,)
    with SQLiteStore(database) as store:
        store.save_conversation('new', {'conversation_id': 'new'})
        update = MemoryDraft(scope='project', key='output preference', content='Use an annotated table.')
        changed, = store.save_memories(context, [update], conversation_id='new', message_id='m2')
        assert changed['memory_id'] == saved[1]['memory_id']
        assert store.list_memories(context, 'project') == [changed]
        assert changed['source_conversation_id'] == 'new'
        elsewhere = MemoryContext('another', 'pre34', tmp_path / 'another')
        assert store.list_memories(elsewhere, 'global') == [saved[2]]
        assert not store.list_memories(elsewhere, 'character')
        assert not store.list_memories(elsewhere, 'project')
        later = MemoryContext('phainon', 'v36_khaslana', tmp_path)
        store.save_memories(later, drafts, conversation_id='new', message_id='m3')
        assert {row['timeline_id'] for row in store.list_memories(later, 'global')} == {'v36_khaslana'}
        assert {row['timeline_id'] for row in store.list_memories(context, 'global')} == {'pre34'}


def test_execution_record_follows_dialogue_and_leaves_phi_last(tmp_path: Path) -> None:
    orch = Orchestrator(DshBridgeDialogueModel(), DshSdkDriver())
    context = ConversationContext('work', ProjectRef(tmp_path))
    profile = load_phainon(context.timeline_id)
    history = [('user', '北门排在哪天？'), ('assistant', '我看看。')]
    for result in (None, {'details': {'summary': '北门：周四'}}):
        messages = orch._dialogue_messages(context, profile, history, '接着聊。', 'collab', execution_result=result)
        assert messages[1:-1] == history
        role, tail = messages[-1]
        assert role == 'system'
        directive = f'接着聊。\n\n{profile.post_history_instructions}'
        if result is None:
            assert tail == directive
        else:
            record, separator, remainder = tail.partition('\n\n')
            assert separator and remainder == directive
            assert json.loads(record.split('\n', 1)[1]) == result


def test_worldbook_selection_and_live_runtime_context_use_real_assets(tmp_path: Path) -> None:
    early = load_phainon('pre34')
    later = load_phainon('v36_khaslana')
    truth = later.worldbooks[1].entries[0]
    query = ' / '.join(truth.keys)
    public = early.worldbooks[0].entries[0]
    context = MemoryContext('phainon', early.timeline_id, tmp_path)

    def data(profile, history, memory_context=context):
        prompt = context_message(profile, history, memory_context, 'collab', 'auto', None)
        return json.loads(prompt.split('\n', 1)[1])

    history = [('user', ' / '.join(public.keys)), ('assistant', '我听见了。'), ('user', query)]
    captured = data(early, history)
    assert public.title in {entry['title'] for entry in captured['worldbook']}
    assert truth.title not in {entry['title'] for entry in captured['worldbook']}
    assert truth.title in {entry['title'] for entry in data(
        later, [('user', query)], MemoryContext('phainon', later.timeline_id, tmp_path),
    )['worldbook']}
    assert public.title not in {entry['title'] for entry in data(
        early, [('user', ' / '.join(public.keys)), *[('user', '。')] * 8],
    )['worldbook']}
    every_key = ' '.join(key for book in later.worldbooks for entry in book.entries for key in entry.keys)
    capped = data(later, [('user', every_key)], MemoryContext('phainon', later.timeline_id, tmp_path))
    assert len(capped['worldbook']) <= 5
    assert sum(len(row['title']) + len(row['content']) for row in capped['worldbook']) <= 1800
    scene = captured['runtime']
    assert scene['project_name'] == tmp_path.name and Path(scene['workspace']) == tmp_path
    assert scene['mode'] == 'collab' and scene['permission_preset'] == 'auto'
    assert datetime.fromisoformat(scene['local_datetime']).utcoffset() == datetime.now().astimezone().utcoffset()
