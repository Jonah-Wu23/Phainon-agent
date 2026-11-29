import json
from pathlib import Path

from phainon_agent.core.execution import EngineSessionRef, ModelSelection, TaskRequest
from phainon_agent.drivers.execution.dsh_diagnostics import _StderrRing
from phainon_agent.drivers.execution.dsh_turn import _Turn, _permission, _sandbox_diagnostic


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
