from pathlib import Path
from secrets import token_urlsafe

import pytest

from phainon_agent.backend.connections import ConnectionService
from phainon_agent.backend.connections_http import AnthropicDialogueModel
from phainon_agent.backend.settings import ConnectionProfile
from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.storage.sqlite import SQLiteStore


@pytest.mark.asyncio
async def test_anthropic_rejects_system_after_dialogue_before_opening_client():
    adapter = AnthropicDialogueModel(ConnectionProfile(provider='anthropic'))
    with pytest.raises(ValueError, match='无法原位发送历史中的 system'):
        await anext(adapter.stream_reply([('user', '查看工作记录'), ('system', '工作记录')]))
    assert adapter._client is None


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
