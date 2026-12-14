import argparse
import asyncio
import json
import os
import subprocess
from pathlib import Path
from uuid import uuid4

from phainon_agent.core.execution import ModelSelection, ProjectRef, TaskRequest
from phainon_agent.drivers.dialogue.dsh_bridge import DshBridgeDialogueModel
from phainon_agent.drivers.execution.dsh_sdk import DshSdkDriver
from runtimes.dsh import desktop_sdk_launch


def catalog(mode):
    argv, env = desktop_sdk_launch(**{mode: True})
    cwd = Path(env["PHAINON_DSH_BRIDGE_CWD"])
    cwd.mkdir(parents=True, exist_ok=True)
    response = subprocess.run(argv, env=env, cwd=cwd, capture_output=True, timeout=120)
    response.check_returncode()
    return json.loads(response.stdout)


async def exercise(model, work):
    bridge = DshBridgeDialogueModel(model)
    try:
        reply = "".join([t async for t in bridge.stream_reply([("user", "用一句话描述清晨。")])])
        if not reply.strip():
            raise RuntimeError("订阅回复为空")
        record(dialogue_chars=len(reply.strip()))
    finally:
        await bridge.aclose()
    project = ProjectRef(work)
    async with DshSdkDriver(default_model=model) as driver:
        session = await driver.open_session(project)
        task = TaskRequest(str(uuid4()), str(uuid4()),
                           "用写文件工具在当前目录新建 morning.txt，写一句早安。只做这件事。")
        completed = tool = False
        async for event in driver.run_turn(session, task):
            if event.event_type == "tool.completed":
                tool |= event.payload.get("ok") is True
            if event.event_type == "turn.completed":
                completed = True
            if event.event_type in ("turn.failed", "turn.cancelled", "approval.requested"):
                record(event=event.event_type, code=event.payload.get("error_code"))
                raise RuntimeError("订阅执行未完成")
        path = work / "morning.txt"
        if not (completed and tool and path.is_file() and path.stat().st_size):
            raise RuntimeError("缺少工具成功事件或目标文件")
        record(tool=True, written=True)
    async with DshSdkDriver(default_model=model) as driver:
        resumed = await driver.open_session(project, session)
        if resumed.session_id != session.session_id:
            raise RuntimeError("会话未恢复")
        record(resumed=True)


def record(**data):
    line = json.dumps(data, ensure_ascii=False)
    print(line, flush=True)
    with (folder / "results.jsonl").open("a", encoding="utf8") as output:
        print(line, file=output)


async def run():
    here = Path(__file__).resolve().parents[2]
    lock = json.loads((here / "runtimes/dsh/manifest.json").read_text("utf8"))
    plugins = lock["pluginCatalog"]
    for runtime, executable in zip(lock["runtimes"], args.exe, strict=True):
        for version in (plugins["previousVersion"], plugins["version"]):
            pair = folder / f"{runtime['baseline']}-{version}"
            pair.mkdir()
            home = (args.runtime / version / "home").resolve(strict=True)
            os.environ.update(PHAINON_DSH_EXE=str(executable.resolve(strict=True)),
                              DSH_HOME=str(home),
                              PHAINON_DSH_STATE_DIR=str(pair / "state"),
                              PHAINON_APP_DATA=str(pair / "data"), TEMP=str(pair), TMP=str(pair))
            probe = catalog("probe")
            if (set(probe["core"].values()) != {runtime["baseline"]} or
                    probe["plugin"]["version"] != version or not probe["plugin"]["available"]):
                raise RuntimeError("实际加载版本与目标不符")
            rows = catalog("list_models")["providers"]
            routes = {r["provider"]: [m["id"] for m in r["models"]] for r in rows
                      if r["provider"] in plugins["providers"] and r["registered"]
                      and r["status"] == "ok" and r["models"]}
            record(pair=pair.name, counts={k: len(v) for k, v in routes.items()})
            if not args.provider:
                continue
            choices = [name for name in routes.get(args.provider, []) if "k3" not in name.casefold()]
            if not choices or (args.model and args.model not in choices):
                record(provider=args.provider, unavailable=True)
                raise SystemExit(3)
            work = pair / "work"
            work.mkdir()
            record(provider=args.provider)
            try:
                async with asyncio.timeout(180):
                    await exercise(ModelSelection(args.provider, args.model or choices[0]), work)
            except (RuntimeError, TimeoutError) as error:
                detail = str(error)
                record(failure=type(error).__name__,
                       code=detail if detail.startswith("DSH 订阅对话失败：") else None)
                raise SystemExit(3) from error


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--exe", type=Path, nargs=2, required=True)
    parser.add_argument("--provider")
    parser.add_argument("--model")
    args = parser.parse_args()
    if args.model and not args.provider:
        parser.error("指定 model 时需要指定 provider")
    folder = args.runtime.resolve().parent / ("subscription-" + uuid4().hex[:10])
    folder.mkdir()
    print(folder.name, flush=True)
    asyncio.run(run())
