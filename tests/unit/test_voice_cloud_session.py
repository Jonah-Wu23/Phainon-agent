from pathlib import Path

import pytest

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.storage.sqlite import SQLiteStore
from phainon_agent.voice.dashscope import DashScopeSpeech


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv('PHAINON_BUNDLED_ASSETS', str(tmp_path / 'bundled'))
    with SQLiteStore(tmp_path / 'session.sqlite3') as database:
        yield Sidecar(database, lambda event: None, tmp_path / 'characters')


async def test_saved_credentials_refresh_active_runtime_and_fall_back_to_env(app, monkeypatch):
    monkeypatch.setenv('DASHSCOPE_API_KEY', 'environment-test-value')
    monkeypatch.setenv('DASHSCOPE_BASE_URL', 'https://test-env.cn-beijing.maas.aliyuncs.com/api/v1')
    for name in ('DASHSCOPE_WORKSPACE', 'DASHSCOPE_WORKSPACE_ID', 'WorkspaceId'):
        monkeypatch.delenv(name, raising=False)
    session = app.voice_session()
    runtime = session._voice()
    original = runtime._speech()
    assert original._endpoint.workspace == 'test-env'
    probes = []

    async def probe(client):
        probes.append(client)

    monkeypatch.setattr(DashScopeSpeech, 'probe', probe)
    await app.dispatch('settings.desktop.save', {
        'dashscope_api_key': 'saved-test-value',
        'dashscope_base_url': 'https://test-saved.ap-southeast-1.maas.aliyuncs.com/api/v1/',
    })
    assert await app.dispatch('settings.voice.probe_cloud', {}) == {'reachable': True}
    client = runtime._speech()
    assert client is probes[0] and session._voice() is runtime and client is not original
    assert client._endpoint.region == 'ap-southeast-1' and client._api_key == 'saved-test-value'
    assert client._asr_url == 'wss://test-saved.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference'
    await app.dispatch('settings.desktop.save', {'clear_dashscope_api_key': True, 'dashscope_base_url': ''})
    fallback = runtime._speech()
    assert fallback is not client and fallback._api_key == 'environment-test-value'
    assert fallback._endpoint == original._endpoint


async def test_enrollment_binds_only_after_success(app, monkeypatch, tmp_path):
    await app.dispatch('settings.desktop.save', {
        'dashscope_api_key': 'enroll-test-value', 'dashscope_base_url': 'https://demo.cn-beijing.maas.aliyuncs.com',
    })
    bundled = app.desktop_preferences.bundled_phainon_voice_path
    params = {'source': 'bundled_phainon', 'character_id': 'phainon', 'timeline_id': 'pre34'}
    with pytest.raises(FileNotFoundError, match='内置白厄参考音频'):
        await app.dispatch('settings.voice.enroll', params)
    bundled.parent.mkdir(parents=True)
    bundled.touch()
    custom = tmp_path / 'selected.wav'
    calls = []

    async def enroll(client, path: Path):
        calls.append(path)
        if path == custom:
            return 'test-selected-voice'
        if path == bundled:
            return 'test-bundled-voice'
        raise RuntimeError('EnrollmentFailed: sample rejected')

    monkeypatch.setattr(DashScopeSpeech, 'enroll', enroll)
    result = await app.dispatch('settings.voice.enroll', params)
    assert calls == [bundled] and result['voice_id'] == 'test-bundled-voice'
    assert set(result['preferences']['voices_set']) == {'phainon:pre34', 'phainon:v36_khaslana'}
    await app.dispatch('settings.voice.enroll', {**params, 'source': 'file', 'path': str(custom),
                                                'apply_both_timelines': False})
    with pytest.raises(RuntimeError, match='EnrollmentFailed'):
        await app.dispatch('settings.voice.enroll', {**params, 'source': 'file', 'path': str(tmp_path / 'bad.wav')})
    saved = app.desktop_preferences.read()
    assert saved.voice_for('phainon', 'pre34') == 'test-selected-voice'
    assert saved.voice_for('phainon', 'v36_khaslana') == 'test-bundled-voice'
