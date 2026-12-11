import json
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path
from secrets import compare_digest, token_urlsafe

import pytest

from phainon_agent.backend.connections import ConnectionService
from phainon_agent.backend.connections_dsh import selection
from phainon_agent.backend.connections_http import _anthropic_messages
from phainon_agent.backend.settings import ApplicationSettings, ConnectionProfile, ConnectionSettings
from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.core.dialogue import SystemTail
from phainon_agent.core.execution import ModelSelection
from phainon_agent.storage.sqlite import SQLiteStore


def test_anthropic_preserves_order_and_system_constraints():
    messages = [
        ('system', '按角色格式回复'), ('user', '查看工作记录'), ('system', '工作记录'),
        ('assistant', '已查看'), ('user', '说一下结果'),
        ('system', SystemTail('核对工作记录后裁决', '只用角色口吻回复')),
    ]
    system, history = _anthropic_messages(messages)
    assert system.startswith(messages[0][1])
    assert [message['role'] for message in history] == ['user', 'assistant', 'user']
    frames = [json.loads(block['text']) for message in history for block in message['content']]
    assert frames == [{'role': role, 'content': text} for role, text in messages[1:]]


@pytest.mark.asyncio
async def test_rejected_route_preserves_saved_settings_and_live_drivers(tmp_path):
    with SQLiteStore(tmp_path / 'settings.sqlite3') as store:
        sidecar = Sidecar(store, print, tmp_path)
        service = sidecar.connections
        await sidecar.dispatch('settings.connections.save', {'dialogue': {
            'channel': 'standard_api', 'provider': 'deepseek', 'model': 'deepseek-chat',
        }})
        settings = await sidecar.dispatch('settings.connections.get', {})
        previous = service.drivers()
        with pytest.raises(ValueError, match='模型'):
            await sidecar.dispatch('settings.connections.save', {'dialogue': {'model': ''}})
        assert not sidecar.route_pending
        await sidecar.refresh_route()
        assert await sidecar.dispatch('settings.connections.get', {}) == settings
        assert service.drivers() is previous


@pytest.mark.skipif(sys.platform != 'win32', reason='使用 Windows 当前用户的真实 DPAPI')
def test_connection_credential_is_inherited_only_on_the_same_provider_and_origin():
    with SQLiteStore(Path(':memory:')) as store:
        service = ConnectionService(store)
        saved = service.save_settings({'dialogue': {
            'channel': 'standard_api', 'provider': 'openai', 'model': 'gpt-4.1-mini',
            'api_key': token_urlsafe(),
        }, 'share_dialogue': True})
        assert saved['dialogue']['api_key_set'] and 'api_key' not in saved['dialogue']

        same = {'base_url': 'https://API.OPENAI.COM:443/v1/'}
        draft, _, _ = service._draft({'target': 'execution', 'profile': same})
        assert draft.public()['api_key_set']
        assert service.save_settings({'dialogue': same})['dialogue']['api_key_set']

        for patch in (
            {'provider': 'deepseek'},
            {'base_url': 'http://api.openai.com/v1'},
            {'base_url': 'https://api.openai.com:444/v1'},
            {'base_url': 'https://api.deepseek.com/v1'},
        ):
            draft, _, _ = service._draft({'profile': patch})
            assert not draft.public()['api_key_set']
        assert service.get_settings()['dialogue']['api_key_set']

        moved = {'base_url': 'https://api.deepseek.com/v1'}
        assert not service.save_settings({'dialogue': moved})['dialogue']['api_key_set']
        assert not service.save_settings({'dialogue': same})['dialogue']['api_key_set']
        new = {'provider': 'deepseek', **moved, 'api_key': token_urlsafe()}
        assert service.save_settings({'dialogue': new})['dialogue']['api_key_set']


def test_execution_route_id_persists_and_only_tracks_the_effective_binding(tmp_path):
    database = tmp_path / 'settings.sqlite3'
    with SQLiteStore(database) as store:
        service = ConnectionService(store)
        initial = service.execution_route_id()
        service.save_settings({'dialogue': {
            'channel': 'standard_api', 'provider': 'deepseek', 'model': 'deepseek-chat',
        }})
        assert service.execution_route_id() == initial
        service.save_settings({'execution': {
            'channel': 'standard_api', 'provider': 'openai', 'model': 'gpt-4.1-mini',
        }})
        separate = service.execution_route_id()
        assert separate != initial
        service.save_settings({'share_dialogue': True})
        shared = service.execution_route_id()
        assert shared not in (initial, separate)
        service.save_settings({'execution': {'model': 'gpt-4.1'}})
        assert service.execution_route_id() == shared

    with SQLiteStore(database) as store:
        service = ConnectionService(store)
        assert service.execution_route_id() == shared
        draft, _, _ = service._draft({'target': 'execution', 'profile': {'model': 'deepseek-reasoner'}})
        assert draft.model == 'deepseek-reasoner' and service.execution_route_id() == shared
        service.save_settings({'dsh_exe': str(tmp_path)})
        assert service.execution_route_id() != shared


@pytest.mark.skipif(sys.platform != 'win32', reason='使用 Windows 当前用户的真实 DPAPI')
def test_execution_credential_rotation_changes_opaque_route_id():
    with SQLiteStore(Path(':memory:')) as store:
        service = ConnectionService(store)
        first = token_urlsafe()
        service.save_settings({'execution': {
            'channel': 'standard_api', 'provider': 'openai', 'model': 'gpt-4.1-mini', 'api_key': first,
        }})
        before = service.execution_route_id()
        service.save_settings({'execution': {'api_key': first}})
        assert service.execution_route_id() == before
        second = token_urlsafe()
        service.save_settings({'execution': {'api_key': second}})
        after = service.execution_route_id()
        assert after != before and all(key not in after for key in (first, second))
        assert set(service.get_settings()) == {'dsh_exe', 'share_dialogue', 'dialogue', 'execution'}


@pytest.mark.skipif(sys.platform != 'win32', reason='使用 Windows 当前用户的真实 DPAPI')
def test_windows_credential_migration_cleans_old_pages_and_resumes_after_busy_wal(tmp_path):
    database = tmp_path / 'settings.sqlite3'
    wal = database.with_name(database.name + '-wal')
    journal = database.with_name(database.name + '-journal')
    profile = 'application.connections'
    retired, first, updated = (token_urlsafe(48) for _ in range(3))
    route_id = token_urlsafe()
    legacy = {'dialogue': {'provider': 'openai', 'model': 'gpt-4.1-mini', 'api_key': retired},
              'share_dialogue': True, '_execution_route_id': route_id}
    with SQLiteStore(database) as store:
        store.save_driver_profile(profile, legacy)

    with closing(sqlite3.connect(database)) as reader:
        assert reader.execute('PRAGMA journal_mode = WAL').fetchone() == ('wal',)
        legacy['dialogue']['api_key'] = first
        with reader:
            reader.execute('UPDATE driver_profiles SET data = ? WHERE id = ?', (json.dumps(legacy), profile))
        in_old_page = retired.encode() in database.read_bytes()
        in_old_wal = first.encode() in wal.read_bytes()
        assert in_old_page and in_old_wal
        reader.execute('BEGIN')
        reader.execute('SELECT id FROM driver_profiles').fetchall()
        with SQLiteStore(database) as store:
            store._db.execute('PRAGMA busy_timeout = 0')
            with pytest.raises(sqlite3.OperationalError, match='清理 WAL'):
                ApplicationSettings(store).read()
            partial = store.get_driver_profile(profile)
            assert partial.get('_credential_cleanup_pending') is True
            assert '_api_key_ref' in partial['dialogue'] and 'api_key' not in partial['dialogue']
        reader.rollback()

    with SQLiteStore(database) as store:
        settings = ApplicationSettings(store)
        original = settings.read()
        same_key = compare_digest(original.dialogue.api_key.get_secret_value(), first)
        assert same_key and settings.execution_route_id() == route_id
        document, encrypted = store.get_connection_profile(profile)
        assert '_credential_cleanup_pending' not in document
        assert set(encrypted) == {document['dialogue']['_api_key_ref']}
        assert 'api_key' not in document['dialogue'] and 'api_key' not in original.public()['dialogue']
        settings.save({'dialogue': {'model': 'gpt-4.1'}})
        retained = compare_digest(settings.read().dialogue.api_key.get_secret_value(), first)
        assert retained
        settings.save({'dialogue': {'api_key': updated}})
        rotated = compare_digest(settings.read().dialogue.api_key.get_secret_value(), updated)
        assert rotated
        protected_paths = (database, wal, journal)
        no_plaintext = all(value.encode() not in file.read_bytes()
                           for file in protected_paths if file.exists() for value in (retired, first, updated))
        assert no_plaintext

    script = (
        'import sys; from pathlib import Path; '
        'from phainon_agent.backend.settings import ApplicationSettings; '
        'from phainon_agent.storage.sqlite import SQLiteStore; '
        'store = SQLiteStore(Path(sys.argv[1])); '
        'print(ApplicationSettings(store).read().public()["dialogue"]["api_key_set"]); store.close()'
    )
    def reopened() -> bool:
        result = subprocess.run([sys.executable, '-c', script, str(database)], capture_output=True,
                                text=True, check=True, timeout=15)
        return result.stdout.strip() == 'True'

    assert reopened()
    with SQLiteStore(database) as store:
        cleared = ApplicationSettings(store).save({'dialogue': {'api_key': ''}})
        assert not cleared.public()['dialogue']['api_key_set']
        cleared_blob_store = not store.get_connection_profile(profile)[1]
        assert cleared_blob_store
    assert not reopened()


def test_shared_and_separate_bindings_preserve_api_and_subscription_routes():
    standard = ConnectionProfile(channel='standard_api', provider='deepseek',
                                 model='deepseek-flash', base_url='https://api.deepseek.com')
    subscription = ConnectionProfile(channel='dsh_subscription', provider='codex-chatgpt',
                                     model='gpt-5')
    shared_api = ConnectionSettings(share_dialogue=True, dialogue=standard)
    separate_api = ConnectionSettings(share_dialogue=False, execution=standard)
    shared_subscription = ConnectionSettings(share_dialogue=True, dialogue=subscription)
    separate_subscription = ConnectionSettings(share_dialogue=False, execution=subscription)
    for settings in (shared_api, separate_api):
        route = settings.binding('execution')
        assert route.endpoint == 'https://api.deepseek.com'
        assert selection(route, execution=True) == ModelSelection(
            'phainon-standard-api', 'deepseek-flash')
    for settings in (shared_subscription, separate_subscription):
        route = settings.binding('execution')
        assert route.provider == 'codex-chatgpt' and route.model == 'gpt-5'
        assert selection(route, execution=True) == ModelSelection('codex-chatgpt', 'gpt-5')
