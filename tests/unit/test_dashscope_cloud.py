import base64
import io
import json
import sys
import wave
from functools import partial

import httpx
import pytest

from phainon_agent.voice import enrollment
from phainon_agent.voice.dashscope import DashScopeSpeech, parse_dashscope_base_url

_BASE = 'https://workspace-test.cn-beijing.maas.aliyuncs.com'
_KEY = 'test-dummy-key-unused-outside-test'


@pytest.mark.parametrize('path', ['', '/', '/api/v1', '/api/v1/'])
def test_normalizes_workspace_url_without_importing_sdk(monkeypatch, path):
    monkeypatch.setitem(sys.modules, 'dashscope', None)
    endpoint = parse_dashscope_base_url(_BASE.upper() + ':443' + path)
    assert (endpoint.base_url, endpoint.workspace, endpoint.region) == (
        _BASE, 'workspace-test', 'cn-beijing',
    )
    assert DashScopeSpeech(api_key=_KEY, base_url=_BASE + path)._asr_url == (
        'wss://workspace-test.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference'
    )


@pytest.mark.parametrize('url', [
    _BASE.replace('https', 'http'), _BASE + ':1234', _BASE + ':bad',
    _BASE + '?', _BASE + '#fragment', _BASE + '/api/ws', _BASE + '//',
    _BASE.replace('https://', 'https://@'), _BASE.replace('https://', 'https://user:pass@'),
    _BASE.replace('workspace-test.', ''), _BASE.replace('workspace-test.', 'a.b.'),
    _BASE.replace('workspace-test', '-a'), _BASE.replace('workspace-test', 'a_b'),
    _BASE.replace('aliyuncs.com', 'aliyuncsXcom'), _BASE.replace('workspace', 'work space'),
])
def test_rejects_urls_outside_workspace_gateway(url):
    with pytest.raises(ValueError, match='百炼服务地址'):
        parse_dashscope_base_url(url)


def test_explicit_settings_override_environment(monkeypatch):
    monkeypatch.setenv('DASHSCOPE_WORKSPACE', 'old-workspace')
    monkeypatch.setenv('DASHSCOPE_BASE_URL', _BASE.replace('workspace-test', 'old-workspace'))
    monkeypatch.setenv('DASHSCOPE_API_KEY', 'unused-dummy-env-value')
    service = DashScopeSpeech.from_env(api_key=_KEY, base_url=_BASE)
    assert service._endpoint.workspace == 'workspace-test'
    assert service._api_key == _KEY
    assert DashScopeSpeech.from_env()._endpoint.workspace == 'old-workspace'
    monkeypatch.setenv('DASHSCOPE_WORKSPACE', 'conflict')
    with pytest.raises(ValueError, match='工作空间不匹配'):
        DashScopeSpeech.from_env()


def test_environment_host_and_legacy_workspace_paths(monkeypatch):
    for name in ('DASHSCOPE_WORKSPACE', 'DASHSCOPE_WORKSPACE_ID', 'DASHSCOPE_BASE_URL',
                 'DASHSCOPE_REGION', 'WorkspaceId', 'PHAINON_DASHSCOPE_HOST'):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv('PHAINON_DASHSCOPE_HOST', 'workspace-test.cn-beijing.maas.aliyuncs.com')
    assert DashScopeSpeech.from_env(api_key=_KEY)._endpoint.base_url == _BASE
    monkeypatch.delenv('PHAINON_DASHSCOPE_HOST')
    monkeypatch.setenv('WorkspaceId', 'legacy-workspace')
    assert DashScopeSpeech.from_env(api_key=_KEY)._endpoint.base_url == _BASE.replace(
        'workspace-test', 'legacy-workspace',
    )


def _mock_http(monkeypatch, handler):
    def checked(request):
        assert request.url == _BASE + '/api/v1/services/audio/tts/customization'
        assert request.headers['Authorization'] == f'Bearer {_KEY}'
        assert request.headers['X-DashScope-Workspace'] == 'workspace-test'
        body = json.loads(request.content)
        assert body['model'] == 'voice-enrollment'
        return handler(body['input'])

    monkeypatch.setattr(enrollment.httpx, 'AsyncClient', partial(
        httpx.AsyncClient, transport=httpx.MockTransport(checked),
    ))


@pytest.fixture
def reference(tmp_path):
    pytest.importorskip('numpy')
    path = tmp_path / 'reference.wav'
    with wave.open(str(path), 'wb') as dest:
        dest.setparams((1, 2, 16_000, 0, 'NONE', 'not compressed'))
        dest.writeframes(bytes.fromhex('000800f8') * 8_000)
    return path


async def test_probe_lists_one_item_and_does_not_require_existing_voice(monkeypatch):
    def handle(fields):
        assert fields == {'action': 'list_voice', 'page_index': 0, 'page_size': 1}
        return httpx.Response(200, json={'output': {'voice_list': []}})

    _mock_http(monkeypatch, handle)
    assert await DashScopeSpeech(api_key=_KEY, base_url=_BASE).probe() is None


async def test_enroll_returns_id_only_after_voice_is_ok(monkeypatch, reference):
    queries = iter(['DEPLOYING', 'OK'])
    actions = []

    def handle(fields):
        actions.append(fields['action'])
        if fields['action'] == 'create_voice':
            assert fields['target_model'] == 'qwen-audio-3.1-tts-plus'
            assert fields['prefix'] == 'phainon'
            mime, sample = fields['audio'].split(',', 1)
            assert mime == 'data:audio/wav;base64'
            with wave.open(io.BytesIO(base64.b64decode(sample)), 'rb') as source:
                assert (source.getnchannels(), source.getsampwidth(), source.getframerate()) == (1, 2, 16_000)
            return httpx.Response(200, json={'output': {'voice_id': 'mock-voice'}})
        assert fields == {'action': 'query_voice', 'voice_id': 'mock-voice'}
        return httpx.Response(200, json={'output': {'status': next(queries)}})

    _mock_http(monkeypatch, handle)
    monkeypatch.setattr(enrollment, '_POLL_SECONDS', 0)
    assert await DashScopeSpeech(api_key=_KEY, base_url=_BASE).enroll(reference) == 'mock-voice'
    assert actions == ['create_voice', 'query_voice', 'query_voice']


async def test_create_failure_preserves_cloud_error_and_hides_request_values(monkeypatch, reference):
    def handle(fields):
        audio = fields['audio']
        return httpx.Response(400, json={
            'code': 'InvalidParameter', 'message': f'不接受该音频：{_KEY} {audio} {audio[:48]}',
        })

    _mock_http(monkeypatch, handle)
    with pytest.raises(RuntimeError, match='InvalidParameter.*不接受该音频') as exc:
        await DashScopeSpeech(api_key=_KEY, base_url=_BASE).enroll(reference)
    assert _KEY not in str(exc.value)
    assert 'data:audio' not in str(exc.value)
    assert len(str(exc.value)) < 150


async def test_query_failure_preserves_cloud_error(monkeypatch, reference):
    def handle(fields):
        if fields['action'] == 'create_voice':
            return httpx.Response(200, json={'output': {'voice_id': 'mock-voice'}})
        return httpx.Response(200, json={'output': {
            'status': 'UNDEPLOYED', 'error_code': 'VoiceRejected', 'error_message': '审核未通过',
        }})

    _mock_http(monkeypatch, handle)
    with pytest.raises(RuntimeError, match='VoiceRejected.*审核未通过'):
        await DashScopeSpeech(api_key=_KEY, base_url=_BASE).enroll(reference)


async def test_pending_voice_times_out(monkeypatch, reference):
    queried = False

    def handle(fields):
        nonlocal queried
        if fields['action'] == 'create_voice':
            return httpx.Response(200, json={'output': {'voice_id': 'mock-voice'}})
        queried = True
        return httpx.Response(200, json={'output': {'status': 'DEPLOYING'}})

    _mock_http(monkeypatch, handle)
    monkeypatch.setattr(enrollment, '_ENROLL_TIMEOUT', 0.01)
    with pytest.raises(TimeoutError, match='音色复刻超过'):
        await DashScopeSpeech(api_key=_KEY, base_url=_BASE).enroll(reference)
    assert queried
