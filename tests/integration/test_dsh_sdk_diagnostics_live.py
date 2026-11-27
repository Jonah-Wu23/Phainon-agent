import io
import json
import os
from pathlib import Path
from uuid import uuid4

import pytest

from phainon_agent.core.execution import EngineSessionRef, ModelSelection, TaskRequest
from phainon_agent.drivers.execution.dsh_sdk import DshProcessError, DshSdkDriver
from phainon_agent.drivers.execution.dsh_turn import _permission, _Turn
from runtimes.dsh import desktop_sdk_launch

pytestmark = pytest.mark.live_dsh


@pytest.mark.parametrize("tag_public_specifier_as_secret", [False, True])
async def test_real_sdk_import_error_has_safe_diagnostic_tail(tag_public_specifier_as_secret):
    try:
        argv, env = desktop_sdk_launch(list_models=True)
    except FileNotFoundError:
        pytest.skip("需要本机桌面版 DSH 及 desktop profile")

    # 使用实际 SDK 导入流程触发 Node 模块解析错误，专用标识只在内存比对。
    private_marker = uuid4().hex
    env["DSH_INSTALL_DIR"] = str(Path.cwd() / ".tmp" / private_marker)
    specifier = "@deepseek-ai/dsh-app-boot/package.json"
    if tag_public_specifier_as_secret:
        env["PHAINON_TEST_ACCESS_TOKEN"] = f"{private_marker}\n{specifier}"

    def launch(*, list_models: bool):
        assert list_models
        return argv, env

    driver = DshSdkDriver(launch=launch)
    with pytest.raises(DshProcessError) as caught:
        await driver.list_models()
    diagnostic = caught.value
    assert diagnostic.returncode not in (None, 0)
    assert len(diagnostic.stderr) <= 32
    errors = "\n".join(diagnostic.stderr)
    workspace = str(Path.cwd())
    if any(value in errors for value in (private_marker, workspace, workspace.replace("\\", "\\\\"))):
        pytest.fail("诊断包含验证路径或环境字段内容", pytrace=False)
    if tag_public_specifier_as_secret and specifier.removesuffix("/package.json") in errors:
        pytest.fail("诊断包含跨行环境字段内容", pytrace=False)
    expected = "[模块标识已保护]" if tag_public_specifier_as_secret else specifier
    if f"Error: Cannot find module '{expected}'" not in diagnostic.stderr:
        pytest.fail("诊断应逐行保留经保护的 Node 导入原因", pytrace=False)
    assert "phase=version-check code=package-missing" in errors


def test_recorded_native_workspace_failure_preserves_both_diagnostics():
    evidence_dir = os.environ.get("PHAINON_DSH_EVIDENCE_DIR")
    if not evidence_dir:
        pytest.skip("通过 PHAINON_DSH_EVIDENCE_DIR 指定已记录原生工作区授权失败的联调目录")
    zstandard = pytest.importorskip("zstandard")
    logs = Path(evidence_dir) / "runtime-state" / "sessions"
    verified = 0
    for log in logs.rglob("session.v4.jsonl.zstd"):
        with log.open("rb") as stored, io.TextIOWrapper(
            zstandard.ZstdDecompressor().stream_reader(stored), encoding="utf-8",
        ) as stream:
            header = json.loads(next(stream))
            session_id = header["id"]
            ref = EngineSessionRef("dsh_sdk", session_id, Path(header["cwd"]),
                                   ModelSelection("codex-chatgpt", "gpt-6.2-sol"))
            turn = None
            for line in stream:
                native = json.loads(line)
                kind = native["type"]
                if kind == "turn/start":
                    identity = str(native["data"]["turn"])
                    turn = _Turn(ref, _permission("workspace-write"), TaskRequest(identity, identity, ""))
                if turn is None or kind not in ("turn/start", "tool/call", "tool/result"):
                    continue
                turn.feed_event(session_id, native)
                event = turn.events.get_nowait()
                if kind != "tool/result" or native["data"].get("error", {}).get("code") != (
                    "SANDBOX_PREPARATION_FAILED"
                ):
                    continue
                payload = event.payload
                if payload["result"] != native["data"]["message"]["content"] or payload["raw_error"] != (
                    native["data"]["error"]
                ):
                    pytest.fail("归一化事件保留了错误身份和内容契约检查的偏差", pytrace=False)
                assert payload["ok"] is False
                assert payload["error_code"] == "SANDBOX_PREPARATION_FAILED"
                assert payload["diagnostic"] == {
                    "code": "workspace_permission_required",
                    "native_code": "SANDBOX_PREPARATION_FAILED",
                    "windows_acl_step": "workspace grant",
                }
                verified += 1
    assert verified >= 1
