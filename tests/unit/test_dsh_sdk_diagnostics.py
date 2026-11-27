from phainon_agent.drivers.execution.dsh_diagnostics import _StderrRing
from phainon_agent.drivers.execution.dsh_turn import _sandbox_diagnostic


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
