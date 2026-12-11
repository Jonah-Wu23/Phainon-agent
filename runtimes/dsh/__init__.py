import os
import shutil
import subprocess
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


def _desktop_candidates(env: dict[str, str]) -> Iterable[str | None]:
    yield env.get("DSH_NODE_EXECUTABLE")
    yield shutil.which(_EXECUTABLE, path=env.get("PATH"))
    for key in ("LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)"):
        if root := env.get(key):
            yield str(Path(root) / "DeepSeek Harness" / _EXECUTABLE)
            yield str(Path(root) / "Programs" / "DeepSeek Harness" / _EXECUTABLE)
    if os.name == "nt" and (root := env.get("SYSTEMROOT")):
        powershell = Path(root) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        output = subprocess.check_output(
            [str(powershell), "-NoProfile", "-NonInteractive", "-Command",
             "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); "
             "Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | ForEach-Object Path; exit 0"],
            encoding="utf-8", creationflags=subprocess.CREATE_NO_WINDOW, timeout=5,
        )
        yield from output.splitlines()


def _desktop_executable(env: dict[str, str]) -> Path:
    if override := env.get("PHAINON_DSH_EXE"):
        return Path(override).resolve(strict=True)

    for candidate in filter(None, _desktop_candidates(env)):
        executable = Path(candidate).resolve()
        if executable.is_file() and (executable.parent / "resources" / "app.asar").is_file():
            return executable
    raise FileNotFoundError(
        "未发现桌面版 DeepSeek Harness；请打开已安装的 DSH，或在设置中选择 EXE。"
        "该问题与模型 API 密钥无关。"
    )


def _node_path(path: Path) -> Path:
    # Rust 的 canonicalize 给出扩展路径；Electron 的模块解析使用标准 Windows 路径。
    if os.name == "nt":
        raw = str(path)
        if raw[:8].casefold() == "\\\\?\\unc\\":
            return Path("\\\\" + raw[8:])
        if path.drive.startswith("\\\\?\\") and path.drive[5:] == ":":
            return Path(raw[4:])
    return path


def desktop_sdk_launch(
    *,
    patch_files: Iterable[Path | str] = (),
    list_models: bool = False,
    dialogue: bool = False,
    probe: bool = False,
    executable: Path | str | None = None,
    dotenv_path: Path | str | None = None,
) -> tuple[list[str], dict[str, str]]:
    if sum((list_models, dialogue, probe)) > 1:
        raise ValueError('DSH 启动只能选择模型列表、订阅对话或版本探测中的一种模式。')
    env = os.environ.copy()
    settings_path = Path(dotenv_path).resolve(strict=True) if dotenv_path is not None else _DOTENV
    settings = dotenv_values(settings_path, interpolate=False)
    for key in _SETTING_KEYS:
        if not env.get(key) and (value := settings.get(key)):
            env[key] = value
    preset = env.get("PHAINON_DEFAULT_PERMISSION_PRESET") or "workspace-write"
    if preset not in _STARTUP_PRESETS:
        raise ValueError("启动预设须为 read-only、workspace-write 或 danger-full-access；auto 按会话切换。")
    executable = Path(executable).resolve(strict=True) if executable is not None else _desktop_executable(env)
    if not executable.is_file():
        raise ValueError("请选择桌面版 DSH 可执行文件")
    archive = executable.parent / "resources" / "app.asar"
    if not archive.is_file():
        raise FileNotFoundError(f"桌面运行时缺少安装归档：{archive}")
    home = Path(env.get("DSH_HOME") or Path.home() / ".dsh").resolve()
    if not (home / "profiles" / "desktop" / "package.json").is_file():
        raise FileNotFoundError(f"DSH_HOME 下没有已初始化的 desktop profile：{home}")
    data = Path(env.get("PHAINON_APP_DATA") or Path(env["LOCALAPPDATA"]) / "PhainonAgent")
    state = _node_path(Path(env.get("PHAINON_DSH_STATE_DIR") or data / "dsh-sdk").resolve())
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
        # rc.5 会拒绝仓库 .env 中的 DSH_HOME 等启动层变量；桥接进程在隔离目录启动，
        # 工作目录仅通过 initialize/session 参数传入，不改变会话项目。
        PHAINON_DSH_BRIDGE_CWD=str(state / "bridge"),
    )
    mode = "dialogue" if dialogue else "models" if list_models else "probe" if probe else "serve"
    if dialogue:
        env['DSH_PROFILE_DIR'] = str(state / 'profiles' / 'phainon-dialogue')
    return [str(executable), str(_ROOT / "desktop-sdk.mjs"), mode,
            *(str(Path(path).resolve(strict=True)) for path in patch_files)], env
