import json
import sqlite3
from datetime import datetime
from pathlib import Path

from phainon_agent.characters.card_codec import CharacterCard
from phainon_agent.characters.card_profile import profile_from_card
from phainon_agent.characters.phainon_loader import load_phainon
from phainon_agent.core.dialogue import MemoryDraft
from phainon_agent.core.dialogue_context import MemoryContext, card_worldbook, context_message
from phainon_agent.core.execution import ProjectRef
from phainon_agent.core.orchestrator import ConversationContext, Orchestrator
from phainon_agent.drivers.dialogue.dsh_bridge import DshBridgeDialogueModel, subscription_messages
from phainon_agent.drivers.dialogue.openai_compatible import OpenAICompatibleDialogueModel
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
        assert upgraded.execute('PRAGMA user_version').fetchone() == (5,)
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
        later = MemoryContext('phainon', 'v36_khaslana', tmp_path, 'khaslana')
        store.save_memories(later, drafts, conversation_id='new', message_id='m3')
        assert {row['timeline_id'] for row in store.list_memories(later, 'global')} == {'khaslana'}
        assert {row['timeline_id'] for row in store.list_memories(context, 'global')} == {'shared'}


def test_execution_record_follows_dialogue_and_leaves_phi_last(tmp_path: Path) -> None:
    from phainon_agent.core.dialogue import SystemTail

    orch = Orchestrator(DshBridgeDialogueModel(), DshSdkDriver())
    context = ConversationContext('work', ProjectRef(tmp_path))
    profile = load_phainon(context.timeline_id)
    history = [('user', '北门排在哪天？'), ('assistant', '我看看。')]
    for facts in (None, '北门：周四'):
        messages = orch._dialogue_messages(context, profile, history, '接着聊。', execution_facts=facts)
        assert messages[1:-1] == history
        role, tail = messages[-1]
        assert role == 'system'
        assert isinstance(tail, SystemTail)
        assert tail.phi == profile.post_history_instructions
        assert tail == f'{tail.instruction}\n\n{tail.phi}'
        if facts is None:
            assert tail.instruction == '接着聊。'
        else:
            record, directive = tail.instruction.split('\n\n')
            assert record == f'执行事实：\n{facts}'
            assert '"details"' not in record and 'phainon.execution-evidence' not in record
            assert directive == '接着聊。'
            projected = subscription_messages('deepseek-account', messages)
            assert projected[1:3] == [{'role': role, 'content': text} for role, text in history]
            assert projected[-2]['role'] == 'user'
            assert facts not in projected[-2]['content']
            assert projected[-1] == {'role': 'system', 'content': f'{messages[0][1]}\n\n{tail}'}


def test_worldbook_selection_and_live_runtime_context_use_real_assets(tmp_path: Path) -> None:
    early = load_phainon('pre34')
    later = load_phainon('v36_khaslana')
    truth = later.worldbooks[1].entries[0]
    query = ' / '.join(truth.keys)
    public = early.worldbooks[0].entries[0]
    context = MemoryContext('phainon', early.timeline_id, tmp_path)

    def data(profile, history, memory_context=context):
        return context_message(profile, history, memory_context, None)

    history = [('user', ' / '.join(public.keys)), ('assistant', '我听见了。'), ('user', query)]
    captured = data(early, history)
    assert public.content in captured and truth.title not in captured
    later_context = MemoryContext('phainon', later.timeline_id, tmp_path)
    assert truth.content in data(later, [('user', query)], later_context)
    assert public.title not in data(early, [('user', ' / '.join(public.keys)), *[('user', '。')] * 8])
    entries = [entry for book in later.worldbooks for entry in book.entries]
    every_key = ' '.join(key for entry in entries for key in entry.keys)
    capped = data(later, [('user', every_key)], later_context)
    selected = [entry for entry in entries if f'{entry.title}：{entry.content}' in capped]
    assert 0 < len(selected) <= 5
    assert sum(len(entry.title) + len(entry.content) for entry in selected) <= 1800
    assert tmp_path.name in captured and str(tmp_path) not in captured
    assert 'permission_preset' not in captured and 'workspace' not in captured
    today = datetime.now().astimezone()
    assert f'{today:%Y}年{today:%m}月{today:%d}日' in captured


def _imported_worldbook(entries, *, scan_depth=2):
    card = CharacterCard({'spec': 'chara_card_v3', 'data': {
        'name': '海图绘者', 'description': '记录潮汐。', 'post_history_instructions': '用航海术语。',
        'character_book': {'scan_depth': scan_depth, 'entries': entries},
    }})
    return profile_from_card(card, 'navigator')


def test_card_worldbook_combines_regex_whole_words_and_secondary_rules():
    profile = _imported_worldbook([
        {'id': 'regex', 'content': '礁石编号', 'keys': [r'\bReef\s+[0-9]+\b'], 'use_regex': True},
        {'id': 'literal', 'content': '词形边界', 'keys': ['port'],
         'extensions': {'match_whole_words': True}},
        {'id': 'delimited', 'content': '方位', 'keys': [r'/^north$/im']},
        {'id': 'old', 'content': '过晚的条目', 'keys': ['archived']},
        *[{'id': str(i), 'content': '潮汐', 'keys': ['tide'], 'secondary_keys': ['salt', 'moon'],
           'selective': True, 'extensions': {'selectiveLogic': i}} for i in range(4)],
    ])

    def ids(text):
        history = [('user', 'archived'), ('assistant', 'NORTH'), ('system', 'port'), ('user', text)]
        return {entry.id for entry in card_worldbook(profile, history)}

    assert ids('report reef 42, tide, salt') == {'regex', 'delimited', '0', '1'}
    assert ids('Port / tide / salt / moon') == {'literal', 'delimited', '0', '3'}
    assert ids('tide') == {'delimited', '1', '2'}


def test_depth_roles_and_last_phi_in_standard_and_subscription_payloads(tmp_path: Path):
    profile = _imported_worldbook([
        {'constant': True, 'content': '开头资料', 'position': 'before_char'},
        {'constant': True, 'content': '定位资料', 'extensions': {'position': 4, 'depth': 2}},
        {'constant': True, 'content': '船员提醒', 'extensions': {'position': 4, 'depth': 1, 'role': 1}},
        {'constant': True, 'content': '今次水位', 'extensions': {'position': 4, 'depth': 0, 'role': 2}},
    ])
    history = [('user', '今天涨潮吗？'), ('assistant', '先看看海图。'), ('user', '请告诉我水位。')]
    model = OpenAICompatibleDialogueModel(model='role-model')
    orch = Orchestrator(model, DshSdkDriver())
    context = ConversationContext('work', ProjectRef(tmp_path), character_id=profile.character_id)
    messages = orch._dialogue_messages(context, profile, history, '接着聊。')
    assert messages[0][1].startswith('开头资料')
    head = messages[0][1]
    tail = (chr(10) * 2).join(('接着聊。', '用航海术语。'))
    expected = [('system', head), history[0], ('system', '定位资料'), history[1],
                ('user', '船员提醒'), history[2], ('assistant', '今次水位'), ('system', tail)]
    standard = model._request_body(messages)['messages']
    assert [(frame['role'], frame['content']) for frame in standard] == expected
    subscription = subscription_messages('codex-chatgpt', messages)
    expected.pop(2)
    expected[-1] = ('system', '接着聊。\n\n定位资料\n\n用航海术语。')
    assert [(frame['role'], frame['content']) for frame in subscription] == expected


def test_codex_preserves_multiple_entries_and_multiline_phi():
    from phainon_agent.core.dialogue import SystemTail

    tail = SystemTail('现场甲\n\n现场乙', '后置甲\n\n后置乙')
    messages = [('system', '开场'), ('user', '提问'), ('system', '甲'), ('assistant', '回话'),
                ('system', '乙'), ('user', '再问'), ('system', tail)]
    wire = subscription_messages('codex-chatgpt', messages)
    assert [frame['role'] for frame in wire] == ['system', 'user', 'assistant', 'user', 'system']
    assert wire[-1]['content'] == '现场甲\n\n现场乙\n\n甲\n\n乙\n\n后置甲\n\n后置乙'
