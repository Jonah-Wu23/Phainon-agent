import asyncio
import hashlib
import json
import os
import sys
from collections import Counter
from pathlib import Path
from uuid import uuid4

from spike_scenario import PHASES, ROUTE, STEER_ACTIVE, STEER_COMMAND, STEER_SETTLED, SpikeScenario, require

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT)]

from phainon_agent.core.execution import ModelSelection, ProjectRef, TaskAmendment, TaskRequest  # noqa: E402
from phainon_agent.drivers.execution.dsh_sdk import DshSdkDriver  # noqa: E402
from runtimes.dsh import desktop_sdk_launch  # noqa: E402


def _fingerprint(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").digest()


async def _steer_active(driver, session, scenario, task):
    active = scenario.workdir / STEER_ACTIVE
    settled = scenario.workdir / STEER_SETTLED
    async with asyncio.timeout(120):
        while not active.is_file():
            await asyncio.sleep(0.05)
    state = await driver.get_turn_state(session)
    require(not settled.exists() and state.status == "running" and state.open_turn_start_seq is not None,
            "中途插入须发生在真实工具执行期间")
    await driver.steer_turn(session, TaskAmendment(turn_id=task.turn_id, text=scenario.steer_text, source="user"))
    scenario.steer_acknowledged(state.last_turn)


async def _turn(driver, session, scenario, phase):
    print(f"开始实测：{phase}", flush=True)
    scenario.begin(phase)
    task = TaskRequest(task_id=uuid4().hex, turn_id=uuid4().hex, prompt=scenario.prompt(phase))
    steered = False
    async for event in driver.run_turn(session, task):
        kind, payload = event.event_type, event.payload
        require(event.turn_id == task.turn_id, "驱动事件须与当前任务回合一致")
        is_root = payload["engine_session_id"] == session.session_id
        if not is_root:
            if kind == "approval.requested":
                await driver.resolve_approval(session, payload["approval_id"], "rejected")
            elif kind.startswith("subagent.") and payload["parent_session_id"] == session.session_id:
                scenario.observe(kind, payload)
            continue
        scenario.observe(kind, payload)
        if kind == "approval.requested":
            await driver.resolve_approval(session, payload["approval_id"], scenario.on_approval(payload))
        elif kind == "assistant.delta" and scenario.on_delta(payload["delta"]):
            await driver.cancel_turn(session, task.turn_id)
        elif phase == "steer" and not steered and kind == "tool.started" and payload["tool_name"] == "pwsh":
            args = payload["args"]
            if isinstance(args, dict) and args.get("command") == STEER_COMMAND:
                await _steer_active(driver, session, scenario, task)
                steered = True
    try:
        scenario.end()
    finally:
        if phase == "exercise" and scenario.workspace_pwsh is not None:
            print(f"workspace-write PowerShell：{json.dumps(scenario.workspace_pwsh)}", flush=True)
    if phase in {"steer", "cancel"}:
        scenario.quiescent(await driver.get_turn_state(session))


async def run(run_dir):
    scenario = SpikeScenario(run_dir)
    project = ProjectRef(cwd=scenario.workdir)
    model = ModelSelection(**ROUTE)
    async with asyncio.timeout(900):
        async with DshSdkDriver(default_model=model) as driver:
            models = await driver.list_models()
            counts = Counter(model_info.provider for model_info in models)
            require(any(row.provider == ROUTE["provider"] and row.model == ROUTE["model"] for row in models),
                    "桌面模型目录缺少试验的订阅模型")
            require(counts["relayone"] > 0, "桌面模型目录缺少 RelayOne API 模型")
            session = await driver.open_session(project)
            require((await driver.get_permission_state(session)).preset == "workspace-write",
                    "生产驱动的新会话须采用 workspace-write")
            verified_presets = {}
            for preset in ("read-only", "danger-full-access", "auto", "workspace-write"):
                selected = await driver.set_permission_preset(session, preset)
                observed = await driver.get_permission_state(session)
                require(selected == observed and observed.preset == preset, "原生权限切换与回读须一致")
                verified_presets[preset] = {"sandbox": observed.sandbox, "approval": observed.approval}
            pid = driver.get_runtime_pid(session)
            for phase in PHASES[:2]:
                await _turn(driver, session, scenario, phase)
            current = await driver.set_permission_preset(session, "auto")
            require(current.preset == "auto", "原生命令须选择 auto")
            for phase in PHASES[2:4]:
                await _turn(driver, session, scenario, phase)
        async with DshSdkDriver(default_model=model) as driver:
            resumed = await driver.open_session(project, stored_ref=session)
            require((await driver.get_permission_state(resumed)).preset == "auto", "重启后须保留原生 auto")
            scenario.resumed(pid, driver.get_runtime_pid(resumed))
            for phase in PHASES[4:]:
                await _turn(driver, resumed, scenario, phase)
    return {"modelCounts": dict(counts), "permission_presets": verified_presets, **scenario.result()}


def main():
    run_dir = ROOT / "evidence" / "phase-0" / uuid4().hex
    run_dir.mkdir(parents=True)
    temp = run_dir / "temp"
    temp.mkdir()
    os.environ.update(PHAINON_DSH_STATE_DIR=str(run_dir / "runtime-state"),
                      PHAINON_DEFAULT_PERMISSION_PRESET="workspace-write", TEMP=str(temp), TMP=str(temp))
    _, env = desktop_sdk_launch()
    desktop_patch = Path(env["DSH_HOME"]) / "profiles" / "desktop" / "cordis.patch.yml"
    before = _fingerprint(desktop_patch)
    try:
        result = asyncio.run(run(run_dir))
    finally:
        require(before == _fingerprint(desktop_patch), "桌面 profile 的 cordis.patch.yml 须保持一致")
    passed = result["workspace_pwsh"]["stdout_verified"]
    summary = json.dumps({**result, "desktopPatchUnchanged": True, "passed": passed}, ensure_ascii=False, indent=2)
    (run_dir / "result.json").write_text(summary + "\n", encoding="utf-8")
    print(summary)
    require(passed, "workspace-write PowerShell 须通过，原生结果见 workspace_pwsh")


if __name__ == "__main__":
    main()
