import json
import sys
from secrets import compare_digest

import pytest

from phainon_agent.backend.desktop_preferences import DesktopPreferenceStore
from phainon_agent.storage.sqlite import SQLiteStore

_PROFILE = 'application.desktop'
_TEST_TEXT = 'desktop-dpapi-roundtrip-test-text'
_ENV_TEST_TEXT = 'desktop-dpapi-roundtrip-test'
_BASE_URL = 'https://workspace-test.cn-beijing.maas.aliyuncs.com'


@pytest.fixture(autouse=True)
def isolated_voice_environment(monkeypatch):
    for name in (
        'DASHSCOPE_API_KEY', 'DASHSCOPE_BASE_URL', 'PHAINON_DASHSCOPE_HOST',
        'DASHSCOPE_WORKSPACE', 'DASHSCOPE_WORKSPACE_ID', 'WorkspaceId', 'DASHSCOPE_REGION',
    ):
        monkeypatch.delenv(name, raising=False)


@pytest.mark.skipif(sys.platform != 'win32', reason='使用 Windows 当前用户的真实 DPAPI')
def test_desktop_key_round_trip_and_clear(tmp_path, monkeypatch):
    database = tmp_path / 'desktop.sqlite3'
    with SQLiteStore(database) as sqlite:
        sqlite.save_driver_profile(_PROFILE, {
            'theme': 'okhema_daylight', 'voices': {'phainon:pre34': 'existing-voice'},
        })
        store = DesktopPreferenceStore(sqlite)
        saved = store.save({'dashscope_api_key': _TEST_TEXT, 'dashscope_base_url': _BASE_URL})
        public = saved.public()
        assert public['dashscope_api_key_set'] and public['voice_key_set']
        assert public['dashscope_base_url'] == _BASE_URL and public['voice_base_url_set']
        assert 'dashscope_api_key' not in public and 'dashscope_api_key' not in saved.model_dump()
        assert _TEST_TEXT not in json.dumps(public) + saved.model_dump_json() + repr(saved)
        assert saved.theme == 'pre34' and saved.voice_for('phainon', 'pre34') == 'existing-voice'

        document, credentials = sqlite.get_connection_profile(_PROFILE)
        assert 'dashscope_api_key' not in document
        assert len(credentials) == 1
        assert all(_TEST_TEXT.encode() not in cipher for cipher in credentials.values())
        clean_pages = all(_TEST_TEXT.encode() not in path.read_bytes() for path in tmp_path.iterdir())
        assert clean_pages

        store.save({'power_saver': True})
        retained = store.save({'dashscope_api_key': '', 'motion': 'reduce'})
        assert retained.public()['dashscope_api_key_set']
        assert sqlite.get_connection_profile(_PROFILE)[1] == credentials

        monkeypatch.setenv('DASHSCOPE_API_KEY', _ENV_TEST_TEXT)
        message = store.redact_error(f'失败：{_TEST_TEXT} / {_ENV_TEST_TEXT}')
        assert message == '失败：[凭据已保护] / [凭据已保护]'

    with SQLiteStore(database) as sqlite:
        store = DesktopPreferenceStore(sqlite)
        prefs = store.read()
        assert prefs.dashscope_api_key is not None
        same_text = compare_digest(prefs.dashscope_api_key.get_secret_value(), _TEST_TEXT)
        assert same_text
        assert prefs.power_saver and prefs.motion == 'reduce' and prefs.dashscope_base_url == _BASE_URL
        assert prefs.voice_for('phainon', 'pre34') == 'existing-voice'

        cleared = store.save({'clear_dashscope_api_key': True})
        assert cleared.dashscope_api_key is None and store.read().dashscope_api_key is None
        assert not cleared.public()['dashscope_api_key_set'] and cleared.public()['voice_key_set']
        assert not sqlite.get_connection_profile(_PROFILE)[1]


def test_desktop_voice_address_validation_and_environment(tmp_path, monkeypatch):
    with SQLiteStore(tmp_path / 'desktop.sqlite3') as sqlite:
        store = DesktopPreferenceStore(sqlite)
        prefs = store.read()
        assert prefs.public()['dashscope_base_url'] == '' and not prefs.public()['voice_base_url_set']
        assert not prefs.public()['voice_key_set']

        monkeypatch.setenv('DASHSCOPE_API_KEY', _ENV_TEST_TEXT)
        monkeypatch.setenv('DASHSCOPE_WORKSPACE_ID', 'workspace-test')
        assert prefs.dashscope_api_key is None and prefs.public()['voice_key_set']
        assert prefs.public()['voice_base_url_set']
        assert prefs.dashscope_base_url == '' and not prefs.public()['dashscope_api_key_set']

        saved = store.save({'dashscope_base_url': f' {_BASE_URL}/ '})
        assert saved.dashscope_base_url == _BASE_URL
        invalid_url = _BASE_URL.replace('https://', f'https://{_TEST_TEXT}@')
        with pytest.raises(ValueError, match='dashscope_base_url') as error:
            store.save({'dashscope_base_url': invalid_url, 'power_saver': True})
        assert _TEST_TEXT not in str(error.value)
        with pytest.raises(ValueError, match='未知字段') as error:
            store.save({_TEST_TEXT: True})
        assert _TEST_TEXT not in str(error.value)
        assert not store.read().power_saver and store.read().dashscope_base_url == _BASE_URL
        assert store.save({'dashscope_base_url': ''}).dashscope_base_url == ''


def test_bundled_voice_and_binding_for_phainon_timelines(tmp_path):
    with SQLiteStore(tmp_path / 'desktop.sqlite3') as sqlite:
        assert DesktopPreferenceStore(sqlite).bundled_phainon_voice_path is None
        store = DesktopPreferenceStore(sqlite, bundled_root=tmp_path)
        bundled = tmp_path / 'characters/phainon/voice/phainon_concat.wav'
        assert store.bundled_phainon_voice_path == bundled
        assert not store.read().public()['bundled_phainon_voice_available']
        bundled.mkdir(parents=True)
        assert not store.read().public()['bundled_phainon_voice_available']
        bundled.rmdir()
        bundled.touch()

        store.set_voice('original', 'pre34', 'original-voice', apply_both_timelines=True)
        prefs = store.set_voice('phainon', 'pre34', 'combined-voice', apply_both_timelines=True)
        assert prefs.public()['bundled_phainon_voice_available']
        assert prefs.voice_for('phainon', 'pre34') == 'combined-voice'
        assert prefs.voice_for('phainon', 'v36_khaslana') == 'combined-voice'
        assert prefs.voice_for('original', 'pre34') == 'original-voice'
        assert prefs.voice_for('original', 'v36_khaslana') is None

        prefs = store.set_voice('phainon', 'v36_khaslana', '')
        assert prefs.voice_for('phainon', 'v36_khaslana') is None
        assert prefs.voice_for('phainon', 'pre34') == 'combined-voice'
        prefs = store.set_voice('phainon', 'pre34', '', apply_both_timelines=True)
        assert prefs.public()['voices_set'] == ['original:pre34']
