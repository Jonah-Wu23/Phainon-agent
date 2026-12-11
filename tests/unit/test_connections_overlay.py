from pathlib import Path
from secrets import token_urlsafe

import pytest
import yaml
from pydantic import SecretStr

from phainon_agent.backend.connections_dsh import execution_launch
from phainon_agent.backend.settings import ConnectionProfile


@pytest.fixture
def fake_launcher(monkeypatch, tmp_path):
    calls = []

    def fake(**options):
        calls.append(options)
        return ['dsh'], {'PHAINON_DSH_STATE_DIR': str(tmp_path)}

    monkeypatch.setattr('phainon_agent.backend.connections_dsh.desktop_sdk_launch', fake)
    return calls


def _overlay_patch(argv) -> tuple[dict, str]:
    patch = Path(argv[-1])
    text = patch.read_text(encoding='utf-8')
    return yaml.safe_load(text)[0]['config']['providers']['phainon-standard-api'], text


def test_execution_overlay_keeps_endpoint_and_never_writes_the_key(fake_launcher):
    key = token_urlsafe()
    profile = ConnectionProfile(
        channel='standard_api', provider='deepseek', model='deepseek-flash',
        base_url='https://api.deepseek.com', api_key=SecretStr(key),
    )
    launch = execution_launch('', profile)
    try:
        argv, env = launch()
        route, text = _overlay_patch(argv)
    finally:
        launch.close()
    assert route == {
        'displayName': 'deepseek', 'api': 'openai-completions',
        'baseURL': 'https://api.deepseek.com', 'models': [{'id': 'deepseek-flash'}],
        'apiKeyEnv': 'PHAINON_STANDARD_API_KEY',
    }
    assert env['PHAINON_STANDARD_API_KEY'] == key
    assert key not in text
    assert fake_launcher[-1]['list_models'] is False and fake_launcher[-1]['dialogue'] is False


def test_local_ollama_placeholder_is_limited_to_loopback(fake_launcher):
    local = ConnectionProfile(channel='standard_api', provider='ollama', model='qwen',
                              base_url='http://127.0.0.1:11434/v1')
    launch = execution_launch('', local)
    try:
        argv, env = launch()
        route, _ = _overlay_patch(argv)
    finally:
        launch.close()
    assert route['apiKeyEnv'] == 'PHAINON_STANDARD_API_KEY'
    assert env['PHAINON_STANDARD_API_KEY'] == 'ollama'

    remote = ConnectionProfile(channel='standard_api', provider='deepseek',
                               model='deepseek-flash', base_url='https://api.deepseek.com')
    launch = execution_launch('', remote)
    try:
        argv, env = launch()
        route, _ = _overlay_patch(argv)
    finally:
        launch.close()
    assert 'apiKeyEnv' not in route
    assert 'PHAINON_STANDARD_API_KEY' not in env


def test_subscription_execution_does_not_copy_desktop_provider_config(fake_launcher):
    profile = ConnectionProfile(channel='dsh_subscription', provider='codex-chatgpt', model='gpt-5')
    launch = execution_launch('', profile)
    try:
        argv, env = launch()
    finally:
        launch.close()
    assert argv == ['dsh']
    assert 'PHAINON_STANDARD_API_KEY' not in env
    assert fake_launcher[-1] == {
        'list_models': False, 'dialogue': False, 'probe': False,
    }
