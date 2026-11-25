import os
import shutil
from collections.abc import Iterable
from pathlib import Path

from dotenv import dotenv_values

_ROOT = Path(__file__).resolve().parent
_DOTENV = _ROOT.parents[1] / ".env"
_EXECUTABLE = "DeepSeek Harness.exe"
_SETTING_KEYS = (
    "PHAINON_DSH_EXE",
    "DSH_HOME",
    "PHAINON_DSH_STATE_DIR",
    "PHAINON_DEFAULT_PERMISSION_PRESET",
)
_STARTUP_PRESETS = {"read-only", "workspace-write", "danger-full-access"}


def _desktop_executable(env: dict[str, str]) -> Path:
    if override := env.get("PHAINON_DSH_EXE"):
        return Path(override).resolve(strict=True)

    candidates = [env.get("DSH_NODE_EXECUTABLE"), shutil.which(_EXECUTABLE)]
    for key in ("LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"):
        if root := env.get(key):
            candidates.extend([
                str(Path(root) / "DeepSeek Harness" / _EXECUTABLE),
                str(Path(root) / "Programs" / "DeepSeek Harness" / _EXECUTABLE),
            ])
    for candidate in filter(None, candidates):
        executable = Path(candidate).resolve()
        if executable.is_file() and (executable.parent / "resources" / "app.asar").is_file():
            return executable
    raise FileNotFoundError("未发现桌面版 DeepSeek Harness；请设置 PHAINON_DSH_EXE。")


def desktop_sdk_launch(
    *,
    patch_files: Iterable[Path | str] = (),
    list_models: bool = False,
    dialogue: bool = False,
    dotenv_path: Path | str | None = None,
) -> tuple[list[str], dict[str, str]]:
    if list_models and dialogue:
        raise ValueError('DSH 启动只能选择模型列表或订阅对话中的一种模式。')
    env = os.environ.copy()
    settings_path = Path(dotenv_path).resolve(strict=True) if dotenv_path is not None else _DOTENV
    settings = dotenv_values(settings_path, interpolate=False)
    for key in _SETTING_KEYS:
        if not env.get(key) and (value := settings.get(key)):
            env[key] = value
    preset = env.get("PHAINON_DEFAULT_PERMISSION_PRESET") or "workspace-write"
    if preset not in _STARTUP_PRESETS:
        raise ValueError("启动预设须为 read-only、workspace-write 或 danger-full-access；auto 按会话切换。")
    executable = _desktop_executable(env)
    archive = executable.parent / "resources" / "app.asar"
    if not archive.is_file():
        raise FileNotFoundError(f"桌面运行时缺少安装归档：{archive}")
    home = Path(env.get("DSH_HOME") or Path.home() / ".dsh").resolve()
    if not (home / "profiles" / "desktop" / "package.json").is_file():
        raise FileNotFoundError(f"DSH_HOME 下没有已初始化的 desktop profile：{home}")
    state = Path(env.get("PHAINON_DSH_STATE_DIR") or Path(env["LOCALAPPDATA"]) / "PhainonAgent" / "dsh-sdk").resolve()
    if state.is_relative_to(home) or home.is_relative_to(state):
        raise ValueError("Phainon 的运行状态目录必须和 DSH_HOME 分开。")

    env.update(
        ELECTRON_RUN_AS_NODE="1",
        DSH_HOME=str(home),
        DSH_INSTALL_DIR=str(archive / "dsh" / "node_modules" / "@deepseek-ai" / "dsh"),
        DSH_NODE_EXECUTABLE=str(executable),
        DSH_PERMISSION_MODE=preset,
        DSH_PROFILE="phainon-sdk",
        DSH_PROFILE_DIR=str(state / "profiles" / "phainon-sdk"),
        DSH_TELEMETRY_DISABLED="1",
        PHAINON_DSH_STATE_DIR=str(state),
    )
    mode = "dialogue" if dialogue else "models" if list_models else "serve"
    if dialogue:
        env['DSH_PROFILE_DIR'] = str(state / 'profiles' / 'phainon-dialogue')
    return [str(executable), str(_ROOT / "desktop-sdk.mjs"), mode,
            *(str(Path(path).resolve(strict=True)) for path in patch_files)], env
