import hashlib
import json
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from phainon_agent.core.execution import EngineSessionRef, ModelSelection, TaskRequest
from phainon_agent.drivers.execution.dsh_diagnostics import (
    _StderrRing, primary_diagnostic, public_startup_diagnostic, public_stderr,
)
from phainon_agent.drivers.execution.dsh_rpc import DshProtocolError, DshRouteError, _Rpc, _parse_catalog
from phainon_agent.drivers.execution.dsh_sdk import _check_server_info
from phainon_agent.drivers.execution.dsh_turn import _Turn, _permission, _sandbox_diagnostic

_ROOT = Path(__file__).resolve().parents[2]
_DSH = _ROOT / 'runtimes' / 'dsh'


def _lf_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_text(encoding='utf-8').replace('\r\n', '\n').encode()).hexdigest()


def test_manifest_declares_rc5_range_plugin_catalog_and_bundle_hashes():
    manifest = json.loads((_DSH / 'manifest.json').read_text(encoding='utf-8'))
    assert set(manifest['packages']) == {
        '@deepseek-ai/dsh', '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-sdk-app',
        '@deepseek-ai/dsh-sdk-jsonrpc-server', '@deepseek-ai/dsh-sdk-protocol',
        '@deepseek-ai/dsh-experimental-auto-review',
    }
    assert set(manifest['packages'].values()) == {'0.2.2-rc.5'}
    assert {r['baseline']: r['minimumPlugin'] for r in manifest['runtimes']} == {
        '0.2.2-rc.5': '1.8.0', '0.3.0-rc.1': '1.34.1'}
    catalog = manifest['pluginCatalog']
    assert catalog['package'] == '@eddyskywalker/dsh-chatgpt-subscription'
    assert catalog['version'] == '1.34.1'
    assert 'codearts' in catalog['providers']
    assert len(catalog['providers']) == len(set(catalog['providers'])) == 30
    assert manifest['serverInfo'] == {'name': 'deepseek-harness-sdk-runtime', 'version': '0.0.1'}
    for relative, expected in manifest['bundledBridgeSha256'].items():
        assert _lf_sha256(_DSH / relative) == expected, relative


def test_desktop_sdk_pure_contract_keeps_provider_rows_and_isolates_catalog():
    script = r'''
import assert from 'node:assert/strict';
const mod = await import(process.argv[1]);
const rows = [
  { id: 'llm-pi-ai', config: { providers: { desktop: { api: 'openai-completions' } } } },
  { id: 'permission' },
  { insert: [{ id: 'llm-other', name: '@x/dsh-llm-y' }, { id: 'app-shell', name: 'x' }] },
  { insert: [{ id: 'dsh-chatgpt-subscription',
    name: '@eddyskywalker/dsh-chatgpt-subscription/config' }] },
];
assert.deepEqual(mod.selectProviderPatches(rows, { includeSubscription: false }).map(
  row => row.id ?? row.insert.map(entry => entry.id)),
  ['llm-pi-ai', ['llm-other']]);
assert.deepEqual(mod.selectProviderPatches(rows, { includeSubscription: true })[1].insert.map(
  entry => entry.id), ['llm-other']);
assert.deepEqual(mod.selectProviderPatches(rows, { includeSubscription: true })[2].insert.map(
  entry => entry.id), ['dsh-chatgpt-subscription']);
const isolated = mod.subscriptionConfig({ __jsExpr: 'base()' }).__jsExpr;
assert.match(isolated, /"syncAgentPresets":false/);
assert.match(isolated, /"progressUpdates":false/);
assert.match(mod.mergePiAiConfig({ __jsExpr: 'base()' }, { standard: { api: 'x' } }).__jsExpr,
  /providers/);
const entries = mod.mergeCatalogEntries({
  native: [{ id: 'native', name: '原生' }],
  configurable: [{ provider: 'configurable', displayName: '可配置' }],
  expected: ['plugin-only'], catalogVersion: '1.8.0',
});
assert.deepEqual(entries.map(entry => [entry.provider, entry.source, entry.registered, entry.status]), [
  ['native', 'native', true, 'ok'],
  ['configurable', 'configurable', false, 'not-registered'],
  ['plugin-only', 'plugin-catalog', false, 'not-registered'],
]);
const catalog = await mod.listCatalog([
  { provider: 'ok', registered: true },
  { provider: 'broken', registered: true },
  { provider: 'missing', registered: false, status: 'not-registered' },
], provider => {
  if (provider === 'broken') throw new Error('account-token-should-not-leak');
  return [{ id: 'model', tools: 'unsupported', inputModalities: ['text'] }];
}, 100);
assert.equal(catalog[0].status, 'ok');
assert.deepEqual(catalog[0].models[0], { id: 'model', tools: 'unsupported', inputModalities: ['text'] });
assert.equal(catalog[1].status, 'error');
assert.equal(catalog[1].models.length, 0);
assert.equal(catalog[2].status, 'not-registered');
const failedCatalog = mod.readConfigurableProviders(() => {
  throw new Error('listConfigurableProviders unavailable');
});
assert.deepEqual(failedCatalog.providers, []);
assert.equal(failedCatalog.catalogError,
  '可配置线路目录读取失败：listConfigurableProviders unavailable');
assert.deepEqual(mod.readConfigurableProviders(() => [{ provider: 'configurable' }]), {
  providers: [{ provider: 'configurable' }], catalogError: null,
});
assert.match(mod.readConfigurableProviders(() => ({})).catalogError,
  /^可配置线路目录读取失败：可配置线路目录返回非数组$/);
process.stdout.write('ok');
'''
    node = subprocess.run(['node', '--version'], capture_output=True, text=True)
    if node.returncode:
        pytest.skip('Node.js 不可用')
    result = subprocess.run(
        ['node', '--input-type=module', '-e', script, (_DSH / 'desktop-sdk.mjs').as_uri()],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout == 'ok'


def test_desktop_sdk_version_range_accepts_verified_and_newer_02_versions():
    script = r'''
import assert from 'node:assert/strict';
const mod = await import(process.argv[1]);
const range = '>=0.2.2-rc.5 <0.3.0-0';
const verified = '0.2.2-rc.5';
const label = '0.2.x（不低于 0.2.2-rc.5）';
assert.equal(mod.dshRangeLabel(range), label);
assert.equal(mod.dshVersionStatus(verified, verified, range), 'verified');
for (const actual of ['0.2.2-rc.6', '0.2.2-rc.10', '0.2.2', '0.2.3-alpha.4',
                      '0.2.3', '0.2.4', '0.2.9']) {
  assert.equal(mod.dshVersionStatus(actual, verified, range), 'unverified', actual);
  assert.deepEqual(mod.dshVersionWarning('@deepseek-ai/dsh', actual, verified, range), {
    code: 'version-unverified', package: '@deepseek-ai/dsh',
    verified, actual, range,
  });
  assert.deepEqual(mod.dshVersionWarning('@deepseek-ai/dsh', actual, verified, range, label), {
    code: 'version-unverified', package: '@deepseek-ai/dsh',
    verified, actual, range, rangeLabel: label,
  });
}
assert.equal(mod.dshVersionWarning('@deepseek-ai/dsh', verified, verified, range), null);
assert.equal(mod.dshVersionWarning('@deepseek-ai/dsh', '0.2.2-rc.4', verified, range), null);
for (const actual of ['0.2.2-rc.3', '0.2.2-rc.4']) {
  assert.equal(mod.dshVersionStatus(actual, verified, range), 'too-old', actual);
}
for (const actual of ['0.3.0-alpha.1', '0.3.0-beta.1', '0.3.0-rc.1', '0.3.0', '0.3.1', '1.0.0']) {
  assert.equal(mod.dshVersionStatus(actual, verified, range), 'out-of-range', actual);
}
assert.equal(mod.dshVersionStatus('not-a-version', verified, range), 'invalid');
assert.equal(mod.dshVersionStatus(verified, verified, 'bad-range'), 'invalid');
assert.equal(mod.compareDshVersions('0.2.2-rc.10', '0.2.2-rc.5'), 1);
assert.equal(mod.compareDshVersions('0.2.2', '0.2.2-rc.5'), 1);
assert.equal(mod.compareDshVersions('0.2.3-alpha.4', '0.2.2-rc.5'), 1);
assert.equal(mod.compareDshVersions('0.2.2-rc.5', '0.2.2-rc.5'), 0);
assert.equal(mod.compareDshVersions('0.2.2-rc.5', '0.2.2'), -1);
assert.equal(mod.parseDshVersion('0.2.2-rc.05'), null);
process.stdout.write('ok');
'''
    node = subprocess.run(['node', '--version'], capture_output=True, text=True)
    if node.returncode:
        pytest.skip('Node.js 不可用')
    result = subprocess.run(
        ['node', '--input-type=module', '-e', script, (_DSH / 'desktop-sdk.mjs').as_uri()],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout == 'ok'


def test_parse_catalog_keeps_empty_unregistered_and_native_metadata():
    payload = {
        'schema': 2,
        'providers': [
            {'provider': 'native', 'displayName': '原生线路', 'registered': True, 'status': 'ok',
             'models': [{'id': 'model-a', 'name': '模型 A', 'description': '说明', 'badge': 'beta',
                         'tools': 'unsupported', 'inputModalities': ['text']}]},
            {'provider': 'empty', 'registered': True, 'status': 'empty', 'models': []},
            {'provider': 'missing', 'source': 'plugin-catalog', 'sourceVersion': '1.8.0',
             'registered': False, 'status': 'not-registered', 'models': []},
            {'provider': 'broken', 'registered': True, 'status': 'error',
             'error': '目录读取失败', 'models': []},
        ],
    }
    rows = _parse_catalog(payload)
    assert [(row.provider, row.model) for row in rows] == [
        ('native', 'model-a'), ('empty', ''), ('missing', ''), ('broken', ''),
    ]
    native = rows[0]
    assert native.name == '模型 A' and native.badge == 'beta'
    assert native.input_modalities == ('text',)
    assert native.tools == 'unsupported' and native.registered is True
    assert rows[1].status == 'empty'
    assert rows[2].source == 'plugin-catalog' and rows[2].source_version == '1.8.0'
    assert rows[2].registered is False and rows[2].status == 'not-registered'
    assert rows[3].status == 'error' and rows[3].error == '目录读取失败'
    legacy = _parse_catalog([{'provider': 'legacy', 'models': ['m1', 'm2']}])
    assert [(row.provider, row.model, row.tools) for row in legacy] == [
        ('legacy', 'm1', 'unknown'), ('legacy', 'm2', 'unknown'),
    ]
    with pytest.raises(DshProtocolError):
        _parse_catalog({'schema': 1, 'providers': []})


def test_parse_catalog_keeps_configurable_catalog_error_as_synthetic_row():
    payload = {
        'schema': 2,
        'providers': [{'provider': 'native', 'registered': True, 'status': 'ok', 'models': []}],
        'catalogError': '可配置线路目录读取失败：listConfigurableProviders is unavailable',
    }
    rows = _parse_catalog(payload)
    assert [(row.provider, row.model) for row in rows] == [('native', ''), ('catalog-error', '')]
    error_row = rows[-1]
    assert error_row.display_name == '可配置线路目录'
    assert error_row.source == 'configurable'
    assert error_row.registered is False and error_row.status == 'error'
    assert error_row.error == '可配置线路目录读取失败：listConfigurableProviders is unavailable'


def test_server_info_mismatch_reports_expected_and_actual_without_process_eof():
    with pytest.raises(DshProtocolError, match='serverInfo 身份不匹配.*要求 deepseek-harness-sdk-runtime.*实际 other-runtime'):
        _check_server_info({'name': 'other-runtime', 'version': '0.0.1'})
    with pytest.raises(DshProtocolError, match='serverInfo 协议版本不匹配.*要求 0.0.1.*实际 0.0.2'):
        _check_server_info({'name': 'deepseek-harness-sdk-runtime', 'version': '0.0.2'})
    with pytest.raises(DshProtocolError, match='serverInfo 协议版本不匹配.*实际 未知'):
        _check_server_info({'name': 'deepseek-harness-sdk-runtime', 'version': 'not-a-version'})
    _check_server_info({'name': 'deepseek-harness-sdk-runtime', 'version': '0.0.1'})


def test_route_diagnostic_and_process_error_keep_safe_phase_context():
    line = (b'PHAINON_DSH_DIAGNOSTIC {"phase":"route-check","code":"plugin-unavailable",'
            b'"package":"@eddyskywalker/dsh-chatgpt-subscription","expected":"1.8.0",'
            b'"actual":"1.7.0","provider":"codex-chatgpt","model":"gpt-5"}')
    ring = _StderrRing({})
    ring._record(line, len(line))
    assert ring.snapshot() == (
        'phase=route-check code=plugin-unavailable '
        'package=@eddyskywalker/dsh-chatgpt-subscription expected=1.8.0 actual=1.7.0 '
        'provider=codex-chatgpt model=gpt-5',
    )
    assert public_startup_diagnostic(line) == ring.snapshot()[0]
    assert public_startup_diagnostic(b'not-a-diagnostic') is None
    label = '0.2.x（不低于 0.2.2-rc.5）'
    warning = ('PHAINON_DSH_DIAGNOSTIC {"phase":"version-check","code":"version-unverified",'
               '"package":"@deepseek-ai/dsh","verified":"0.2.2-rc.5","actual":"0.2.2-rc.10",'
               f'"range":">=0.2.2-rc.5 <0.3.0-0","rangeLabel":"{label}"}}').encode()
    warning_ring = _StderrRing({})
    warning_ring._record(warning, len(warning))
    assert warning_ring.snapshot() == (
        'phase=version-check code=version-unverified package=@deepseek-ai/dsh '
        f'verified=0.2.2-rc.5 actual=0.2.2-rc.10 range=>=0.2.2-rc.5 <0.3.0-0 rangeLabel={label}',
    )
    assert primary_diagnostic(warning_ring.snapshot()) is None
    assert primary_diagnostic(ring.snapshot()) == ring.snapshot()[0]
    assert public_stderr('Authorization: Bearer secret\n读取 profile 失败') == (
        'stderr: 身份验证上下文已保护', 'stderr: 配置上下文已保护',
    )

    rpc = object.__new__(_Rpc)
    rpc.process = SimpleNamespace(returncode=1)
    rpc.ring = ring
    error = rpc.process_error('DSH SDK 进程已退出')
    assert error.returncode == 1
    assert 'phase=route-check' in str(error)


def test_route_error_exposes_provider_model_and_rpc_details():
    from phainon_agent.drivers.execution.dsh_rpc import DshRpcError
    cause = DshRpcError('initialize', {'code': -32000, 'message': 'provider/model 未注册'})
    error = DshRouteError('codex-chatgpt', 'gpt-5', cause)
    assert error.code == 'DSH_ROUTE_ERROR'
    assert error.details() == {
        'provider': 'codex-chatgpt', 'model': 'gpt-5',
        'method': 'initialize', 'code': -32000, 'message': 'provider/model 未注册',
    }


def test_stderr_ring_preserves_readable_errors_while_redacting_secrets() -> None:
    ring = _StderrRing({"DASHSCOPE_API_KEY": "dashscope-live-secret-999"})
    err_line = (
        b"Error: connect ECONNREFUSED 127.0.0.1:443 Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret "
        b"api_key=sk-1234567890abcdef1234 dashscope-live-secret-999"
    )
    diag_line = b'PHAINON_DSH_DIAGNOSTIC {"phase":"runtime-boot","code":"boot-failed"}'
    for raw in (
        err_line,
        b"-----BEGIN PRIVATE KEY-----",
        b"SUPER_SECRET_PEM_BODY",
        b"-----END PRIVATE KEY-----",
        b'  "refresh_token": ["continuation-fragment",',
        b'    "next-line-without-a-field-name"],',
        rb"    at loadProfile (C:\Users\account\.env:1:1)",
        diag_line,
    ):
        ring._record(raw, len(raw))

    assert ring.snapshot() == (
        "phase=runtime-boot code=boot-failed",
        "Error: connect ECONNREFUSED [上下文已保护]",
        "[REDACTED PEM BLOCK]",
        "stderr: 身份验证上下文已保护",
        "stderr: 详细内容已保护",
        "stderr: 配置上下文已保护",
    )


def test_sandbox_diagnostic_extracts_windows_acl_workspace_grant() -> None:
    diag = _sandbox_diagnostic(
        False,
        "shell",
        "SANDBOX_PREPARATION_FAILED",
        [{"type": "text", "text": "Error: sandbox-local: windows-acl workspace grant failed: access denied"}],
        {"code": "SANDBOX_PREPARATION_FAILED"},
    )
    assert diag == {
        "code": "workspace_permission_required",
        "native_code": "SANDBOX_PREPARATION_FAILED",
        "windows_acl_step": "workspace grant",
    }
    assert _sandbox_diagnostic(True, "shell", None, []) is None
    assert _sandbox_diagnostic(False, "shell", "APPROVAL_REJECTED", []) is None
    assert _sandbox_diagnostic(False, "read", "SANDBOX_PREPARATION_FAILED", [], {
        "reason": "sandbox-local: windows-acl workspace grant failed: access denied",
    }) is None


def _delegation_turn() -> _Turn:
    ref = EngineSessionRef('dsh_sdk', 'lead', Path.cwd(), ModelSelection('codex-chatgpt', 'gpt-6.2-sol'))
    turn = _Turn(ref, _permission('workspace-write'), TaskRequest('task://owl-adapter', 'turn', ''))
    turn.feed_event('lead', {'type': 'turn/start', 'data': {'turn': 1}})
    turn.events.get_nowait()
    return turn


def test_native_child_descriptor_associates_concurrent_starts_by_session() -> None:
    turn = _delegation_turn()
    children = {'owl-adapter': '检查 DSH 委派通知', 'lead-review': '核对原生委派记录'}
    for child in children:
        turn.start_subagent(child, 'lead', {'parentSessionId': 'lead', 'childSessionId': child})
    for child in reversed(children):
        turn.feed_event(child, {'type': 'subagent/descriptor', 'data': {'label': children[child]}})
        event = turn.events.get_nowait()
        assert event.event_type == 'subagent.spawned'
        assert event.payload['subagent_id'] == child
        assert event.payload['task_summary'] == children[child]
        assert event.payload['role'] is None
    assert turn.events.empty()


def test_subagent_start_prefers_native_fields_and_requires_exact_call_for_backfill() -> None:
    turn = _delegation_turn()
    description = '检查 DSH 委派通知'
    turn.feed_event('lead', {'type': 'tool/call', 'data': {
        'turn': 1, 'callId': 'subagent-call', 'name': 'subagent',
        'arguments': json.dumps({'description': description}),
    }})
    turn.events.get_nowait()

    turn.start_subagent('native', 'lead', {
        'role': 'reviewer', 'taskSummary': '核对原生委派记录', 'callId': 'subagent-call',
    })
    event = turn.events.get_nowait()
    assert event.payload['role'] == 'reviewer'
    assert event.payload['task_summary'] == '核对原生委派记录'

    for child, parent, fields, expected in (
        ('unmatched', 'lead', {}, None),
        ('different-parent', 'child', {'callId': 'subagent-call'}, None),
        ('matched', 'lead', {'callId': 'subagent-call'}, description),
    ):
        turn.start_subagent(child, parent, fields)
        turn.feed_event(child, {'type': 'turn/start', 'data': {'turn': 1}})
        event = turn.events.get_nowait()
        assert event.payload['subagent_id'] == child
        assert event.payload['task_summary'] == expected
