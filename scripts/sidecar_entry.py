import json
import sys
from importlib.resources import files
from pathlib import Path

import runtimes.dsh as dsh

from phainon_agent.backend.sidecar import main
from phainon_agent.characters.phainon_loader import load_ancient_machine_prompt, load_phainon


def check_bundle() -> None:
    import dashscope

    from phainon_agent.voice import devices
    from phainon_agent.voice.vad import SileroVad

    if not getattr(sys, "frozen", False):
        raise RuntimeError("资源检查必须在冻结态运行")
    for timeline in ("pre34", "v36_khaslana"):
        load_phainon(timeline)
    if not load_ancient_machine_prompt():
        raise RuntimeError("古代机械提示词为空")

    sdk = Path(dsh.__file__).with_name("desktop-sdk.mjs")
    if not sdk.read_bytes():
        raise RuntimeError("DSH 桥接脚本为空")
    resource = files(dsh).joinpath("manifest.json")
    if not json.loads(resource.read_text(encoding="utf-8"))["packages"]:
        raise RuntimeError("DSH 版本清单为空")

    voice = files("phainon_agent.voice").joinpath("assets")
    voice.joinpath("silero-vad-LICENSE.txt").read_text(encoding="utf-8")
    SileroVad(Path(voice.joinpath("silero_vad_v5.onnx")))
    print(json.dumps({
        "character_resources": "ok", "dsh_manifest": "ok", "desktop_sdk_on_disk": "ok",
        "silero_cpu": "ok", "sounddevice": devices.__name__, "dashscope": dashscope.__version__,
    }))


if __name__ == "__main__":
    sys.stderr.reconfigure(encoding="utf-8")
    if sys.argv[1:] == ["--check-bundle"]:
        check_bundle()
    else:
        main()
