import asyncio
import csv
import os
import stat
import subprocess
from pathlib import Path


def _validate_project(project: Path) -> None:
    if not project.is_absolute() or project == project.parent or ".." in project.parts:
        raise ValueError(f"Expected an absolute non-root project directory: {project}")
    # 逐级检查上级目录，避免通过 junction 或符号链接重定向授权目标。
    for directory in (*reversed(project.parents), project):
        metadata = directory.lstat()
        if metadata.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(f"Workspace path contains a reparse point: {directory}")
        if not stat.S_ISDIR(metadata.st_mode):
            raise NotADirectoryError(directory)


def _run(executable: Path, *args: str) -> str:
    result = subprocess.run(
        [str(executable), *args],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="oem",
        errors="replace",
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode:
        raise RuntimeError(
            f"{executable.name} exited with code {result.returncode}: "
            f"{result.stderr.strip() or result.stdout.strip()}"
        )
    return result.stdout


def _repair_windows(project: Path) -> None:
    _validate_project(project)
    system32 = Path(os.environ["SystemRoot"]) / "System32"
    _, sid = next(
        csv.reader(_run(system32 / "whoami.exe", "/user", "/fo", "csv", "/nh").splitlines())
    )
    # /grant 追加允许权限，保留已有条目，并由 Windows 处理继承。
    _run(system32 / "icacls.exe", str(project), "/grant", f"*{sid}:(OI)(CI)F")


async def repair_workspace(project: Path) -> None:
    """在已确认的 Windows 项目目录上为当前用户添加可继承的完全控制权限。"""
    if os.name != "nt":
        raise NotImplementedError("Workspace permission repair requires Windows")
    await asyncio.to_thread(_repair_windows, project)
