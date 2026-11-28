import json
import re
from pathlib import Path, PurePosixPath, PureWindowsPath
from tempfile import NamedTemporaryFile
from typing import Any
from urllib.parse import quote


def asset_id(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value):
        raise ValueError(f"无效的角色或素材 ID：{value!r}")
    if PureWindowsPath(value).is_reserved():
        raise ValueError(f"无效的角色或素材 ID：{value!r}")
    return value


def within(root: Path, path: Path) -> Path:
    root, path = root.resolve(), path.resolve()
    if not path.is_relative_to(root):
        raise ValueError(f"素材路径超出指定目录：{path}")
    return path


def relative_asset(root: Path, reference: str) -> Path:
    if not isinstance(reference, str) or not reference or "\\" in reference:
        raise ValueError(f"无效的相对素材路径：{reference!r}")
    path = PurePosixPath(reference)
    if path.is_absolute() or not path.parts or any(
        part == ".." or ":" in part or PureWindowsPath(part).is_reserved() for part in path.parts
    ):
        raise ValueError(f"无效的相对素材路径：{reference!r}")
    return within(root, root.joinpath(*path.parts))


def asset_url(scope: str, root: Path, path: Path) -> str:
    relative = within(root, path).relative_to(root.resolve()).as_posix()
    return f"phainon-asset://localhost/{scope}/{quote(relative)}"


def read_object(path: Path) -> dict[str, Any]:
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError(f"素材清单需要 JSON 对象：{path}")
    return value


def write_object(path: Path, payload: dict[str, Any]) -> None:
    content = json.dumps(payload, ensure_ascii=False, allow_nan=False, indent=2)
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as temp:
        temporary = Path(temp.name)
        try:
            temp.write(content)
            temp.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
