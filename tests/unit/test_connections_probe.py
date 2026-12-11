import json
from pathlib import Path

import pytest

from phainon_agent.backend.connections import ConnectionService, _test_tools
from phainon_agent.backend.library import list_dsh_models
from phainon_agent.core.execution import NormalizedEngineEvent, ProviderModelInfo
from phainon_agent.storage.sqlite import SQLiteStore

_RANGE = '>=0.2.2-rc.5 <0.3.0-0'
_LABEL = '0.2.x（不低于 0.2.2-rc.5）'


class _FakeDialogue:
    async def stream_reply(self, messages, *, structured=False):
        assert messages
        yield 'OK'

    async def aclose(self):
        return None


def _diagnostic(**fields) -> str:
    return 'PHAINON_DSH_DIAGNOSTIC ' + json.dumps(fields, ensure_ascii=False) + '\n'


@pytest.mark.asyncio
async def test_probe_reports_missing_runtime_stage_without_blaming_api_keys(monkeypatch):
    with SQLiteStore(Path(':memory:')) as store:
        service = ConnectionService(store)

        def missing(executable):
            raise FileNotFoundError(
                '未发现桌面版 DeepSeek Harness；请打开已安装的 DSH，或在设置中选择 EXE。'
                '该问题与模型 API 密钥无关。')

        monkeypatch.setattr('phainon_agent.backend.connections.probe_runtime', missing)
        result = await service.probe_dsh({'dsh_exe': 'C:/missing.exe'})
        assert result['found'] is False and result['stage'] == 'executable'
        assert result['ready'] is False
        assert 'API 密钥无关' in result['error']['message']

        def no_profile(executable):
            raise FileNotFoundError('DSH_HOME 下没有已初始化的 desktop profile：C:/dsh')

        monkeypatch.setattr('phainon_agent.backend.connections.probe_runtime', no_profile)
        result = await service.probe_dsh({})
        assert result['found'] is True and result['stage'] == 'profile'


@pytest.mark.asyncio
async def test_probe_keeps_version_mismatch_and_plugin_state(monkeypatch):
    with SQLiteStore(Path(':memory:')) as store:
        service = ConnectionService(store)
        diagnostic = _diagnostic(
            phase='version-check', code='version-mismatch', package='@deepseek-ai/dsh',
            expected=_RANGE, verified='0.2.2-rc.5', actual='0.2.2-rc.3', rangeLabel=_LABEL,
        )

        def mismatch(executable):
            return {'path': 'dsh.exe', 'returncode': 1, 'stdout': '', 'stderr': diagnostic}

        monkeypatch.setattr('phainon_agent.backend.connections.probe_runtime', mismatch)
        result = await service.probe_dsh({})
        assert result['stage'] == 'version' and result['ready'] is False
        assert result['compatibility'] == 'incompatible'
        assert result['diagnostics'] == [
            'phase=version-check code=version-mismatch package=@deepseek-ai/dsh '
            f'expected={_RANGE} verified=0.2.2-rc.5 actual=0.2.2-rc.3 rangeLabel={_LABEL}',
        ]

        plugin = {'available': True, 'version': '1.8.0', 'minimum': '1.8.0',
                  'catalogVersion': '1.8.0',
                  'dshRange': '>=0.2.1-alpha.5 <0.2.4-0',
                  'compatible': True, 'error': None}

        def ready(executable):
            return {
                'path': 'dsh.exe', 'returncode': 0, 'stderr': '',
                'stdout': json.dumps({
                    'core': {'@deepseek-ai/dsh': '0.2.2-rc.5'},
                    'verified': {'@deepseek-ai/dsh': '0.2.2-rc.5'},
                    'range': _RANGE, 'rangeLabel': _LABEL,
                    'compatibility': 'verified', 'warnings': [], 'plugin': plugin,
                }),
            }

        monkeypatch.setattr('phainon_agent.backend.connections.probe_runtime', ready)
        result = await service.probe_dsh({})
        assert result['ready'] is True and result['stage'] == 'ready'
        assert result['compatibility'] == 'verified'
        assert result['version'] == {'@deepseek-ai/dsh': '0.2.2-rc.5'}
        assert result['range'] == _RANGE and result['rangeLabel'] == _LABEL
        assert result['warnings'] == []
        assert result['plugin']['version'] == '1.8.0'
        assert result['plugin']['dshRange'] == '>=0.2.1-alpha.5 <0.2.4-0'

        warning = {'code': 'version-unverified', 'package': '@deepseek-ai/dsh',
                   'verified': '0.2.2-rc.5', 'actual': '0.2.2-rc.10',
                   'range': _RANGE, 'rangeLabel': _LABEL}
        stderr = _diagnostic(phase='version-check', **warning)

        def unverified(executable):
            return {
                'path': 'dsh.exe', 'returncode': 0, 'stderr': stderr,
                'stdout': json.dumps({
                    'core': {'@deepseek-ai/dsh': '0.2.2-rc.10'},
                    'verified': {'@deepseek-ai/dsh': '0.2.2-rc.5'},
                    'range': _RANGE, 'rangeLabel': _LABEL,
                    'compatibility': 'unverified', 'warnings': [warning], 'plugin': plugin,
                }),
            }

        monkeypatch.setattr('phainon_agent.backend.connections.probe_runtime', unverified)
        result = await service.probe_dsh({})
        assert result['ready'] is True and result['compatibility'] == 'unverified'
        assert result['warnings'] == [warning]
        assert result['diagnostics'] == [
            'phase=version-check code=version-unverified package=@deepseek-ai/dsh '
            f'verified=0.2.2-rc.5 actual=0.2.2-rc.10 range={_RANGE} rangeLabel={_LABEL}',
        ]


@pytest.mark.parametrize('actual', [
    '0.2.2-rc.3', '0.2.2-rc.4', '0.3.0-alpha.1', '0.3.0-beta.1', '0.3.0-rc.1',
    '0.3.0', '0.3.1', '1.0.0',
])
@pytest.mark.asyncio
async def test_probe_blocks_versions_outside_range_with_scoped_diagnostic(monkeypatch, actual):
    with SQLiteStore(Path(':memory:')) as store:
        service = ConnectionService(store)
        diagnostic = _diagnostic(
            phase='version-check', code='version-mismatch', package='@deepseek-ai/dsh',
            expected=_RANGE, verified='0.2.2-rc.5', actual=actual, rangeLabel=_LABEL,
        )

        def blocked(executable):
            return {'path': 'dsh.exe', 'returncode': 1, 'stdout': '', 'stderr': diagnostic}

        monkeypatch.setattr('phainon_agent.backend.connections.probe_runtime', blocked)
        result = await service.probe_dsh({})
        assert result['stage'] == 'version' and result['ready'] is False
        assert result['compatibility'] == 'incompatible'
        assert result['diagnostics'] == [
            'phase=version-check code=version-mismatch package=@deepseek-ai/dsh '
            f'expected={_RANGE} verified=0.2.2-rc.5 actual={actual} rangeLabel={_LABEL}',
        ]


@pytest.mark.asyncio
async def test_standard_dialogue_probe_does_not_require_desktop_dsh(monkeypatch):
    with SQLiteStore(Path(':memory:')) as store:
        service = ConnectionService(store)
        monkeypatch.setattr('phainon_agent.backend.connections.standard_dialogue',
                            lambda profile: _FakeDialogue())
        monkeypatch.setattr(
            'phainon_agent.backend.connections.probe_runtime',
            lambda executable: (_ for _ in ()).throw(AssertionError('不应探测 DSH')),
        )
        service.save_settings({'dialogue': {
            'channel': 'standard_api', 'provider': 'deepseek', 'model': 'deepseek-chat',
            'base_url': 'https://api.deepseek.com', 'api_key': 'sk-standard',
        }})
        result = await service.test_connection({'target': 'dialogue', 'profile': {}})
        assert result['ok'] is True
        assert result['checks']['runtime']['status'] == 'not-required'
        assert result['checks']['text']['status'] == 'ok'
        assert result['checks']['tools']['status'] == 'not-applicable'


@pytest.mark.asyncio
async def test_execution_test_reports_missing_runtime_instead_of_text_success(monkeypatch):
    with SQLiteStore(Path(':memory:')) as store:
        service = ConnectionService(store)
        service.save_settings({'execution': {
            'channel': 'standard_api', 'provider': 'deepseek', 'model': 'deepseek-flash',
            'base_url': 'https://api.deepseek.com',
        }})
        monkeypatch.setattr(
            'phainon_agent.backend.connections.probe_runtime',
            lambda executable: (_ for _ in ()).throw(
                FileNotFoundError('未发现桌面版 DeepSeek Harness；该问题与模型 API 密钥无关。')),
        )
        result = await service.test_connection({
            'target': 'execution', 'profile': {}, 'tools': True,
        })
        assert result['ok'] is False
        assert result['checks']['runtime']['status'] == 'executable'
        assert result['checks']['sdk']['status'] == 'not-tested'
        assert result['checks']['tools']['status'] == 'not-tested'


@pytest.mark.asyncio
async def test_tool_probe_reports_approval_without_auto_approving():
    class Driver:
        async def run_turn(self, ref, request):
            yield NormalizedEngineEvent('tool.started', request.turn_id, {})
            yield NormalizedEngineEvent('approval.requested', request.turn_id, {
                'approval_id': 'approval-1',
            })

    result = await _test_tools(Driver(), None)
    assert result['ok'] is False and result['status'] == 'approval-required'
    assert '不会自动放行' in result['detail']


@pytest.mark.asyncio
async def test_dsh_model_rows_keep_status_metadata_and_provider_placeholders():
    class Driver:
        async def list_models(self):
            return [
                ProviderModelInfo('native', 'model-a', name='模型 A', description='说明',
                                  badge='beta', input_modalities=('text',),
                                  display_name='原生线路', source='native', status='ok'),
                ProviderModelInfo('empty', '', status='empty'),
                ProviderModelInfo('missing', '', source='plugin-catalog',
                                  source_version='1.8.0', registered=False,
                                  status='not-registered'),
                ProviderModelInfo('native', 'model-a'),
            ]

    rows = await list_dsh_models(Driver())
    assert [(row['provider'], row['model']) for row in rows] == [
        ('native', 'model-a'), ('empty', ''), ('missing', ''),
    ]
    assert rows[0]['name'] == '模型 A' and rows[0]['badge'] == 'beta'
    assert rows[0]['input_modalities'] == ['text']
    assert rows[1]['status'] == 'empty'
    assert rows[2]['source'] == 'plugin-catalog' and rows[2]['registered'] is False
