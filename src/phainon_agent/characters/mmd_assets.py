import json
import math
import shutil
import stat
from pathlib import Path, PurePosixPath, PureWindowsPath
from tempfile import TemporaryDirectory
from typing import Any
from zipfile import ZipFile

from PIL import Image, ImageDraw
from pymeshio.common import BinaryReader
from pymeshio.pmx import Model, reader

from .asset_paths import within

_MAX_ZIP_BYTES = 1024 ** 3
_BONES = {
    "head": ("頭", "head", "头"),
    "neck": ("首", "neck", "颈", "脖子"),
    "upper_body": ("上半身", "upper body", "upperbody", "spine"),
    "eyes": ("両目", "eyes", "双眼"),
    "left_eye": ("左目", "left eye", "左眼"),
    "right_eye": ("右目", "right eye", "右眼"),
}
_VISEMES = {"a": "あ", "i": "い", "u": "う", "e": "え", "o": "お"}


def _extract_zip(source: Path, root: Path) -> None:
    with ZipFile(source) as archive:
        entries = archive.infolist()
        if sum(entry.file_size for entry in entries) > _MAX_ZIP_BYTES:
            raise ValueError("PMX ZIP 解压后超过 1 GiB")
        seen: set[str] = set()
        for entry in entries:
            name = entry.filename.replace("\\", "/")
            path = PurePosixPath(name)
            if (not path.parts or path.is_absolute()
                    or any(part == ".." or part.endswith((".", " ")) or ":" in part
                           or PureWindowsPath(part).is_reserved() for part in path.parts)
                    or stat.S_ISLNK(entry.external_attr >> 16)):
                raise ValueError(f"PMX ZIP 含不安全的路径：{entry.filename}")
            key = path.as_posix().casefold()
            if key in seen:
                raise ValueError(f"PMX ZIP 包含重复路径：{entry.filename}")
            seen.add(key)
            dest = within(root, root.joinpath(*path.parts))
            if name.endswith("/"):
                dest.mkdir(parents=True, exist_ok=True)
            else:
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(entry) as raw, dest.open("xb") as out:
                    shutil.copyfileobj(raw, out)


def _select_model(root: Path) -> Path:
    models = [path for path in root.rglob("*") if path.is_file() and path.suffix.lower() == ".pmx"]
    primary = root / "model.pmx"
    if primary.is_file():
        return within(root, primary)
    if len(models) != 1:
        raise ValueError(f"PMX 文件夹需要一个模型文件，检测到 {len(models)} 个：{root}")
    return within(root, models[0])


def _read_model(path: Path) -> Model:
    with path.open("rb") as raw:
        header = BinaryReader(raw)
        if header.unpack("4s", 4) != b"PMX ":
            raise ValueError(f"不是有效的 PMX 文件：{path}")
        version = header.read_float()
        if version != 2.0:
            raise ValueError(f"PMX 版本 {version:.2f} 暂不支持；请使用 PMX 2.0：{path}")
        raw.seek(0)
        model = reader.read(raw)
    if not model.vertices or not model.indices or len(model.indices) % 3:
        raise ValueError(f"PMX 未包含有效的三角网格：{path}")
    if min(model.indices) < 0 or max(model.indices) >= len(model.vertices):
        raise ValueError(f"PMX 面索引超出顶点范围：{path}")
    return model


def _aliases(items, candidates: dict[str, tuple[str, ...]]) -> dict[str, str]:
    names = {name.strip().casefold(): item.name or item.english_name
             for item in items for name in (item.name, item.english_name) if name}
    return {key: names[alias] for key, aliases in candidates.items()
            if (alias := next((alias for alias in aliases if alias in names), None)) is not None}


def _rig(model: Model, vertices: list[tuple[float, float, float]]) -> dict[str, Any]:
    axes = tuple(zip(*vertices, strict=True))
    return {
        "schema_version": 1, "bone_profile": "auto_mmd_standard", "scale": 1.0,
        "camera_offset": [0.0, 0.0, 0.0],
        "bone_aliases": _aliases(model.bones, _BONES),
        "viseme_morphs": _aliases(model.morphs, {k: (v, k) for k, v in _VISEMES.items()}),
        "bounds": {"min": [min(axis) for axis in axes], "max": [max(axis) for axis in axes]},
    }


def _preview(path: Path, model: Model, vertices: list[tuple[float, float, float]]) -> None:
    image = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    xs, ys, _ = zip(*vertices, strict=True)
    span = max(max(xs) - min(xs), max(ys) - min(ys), 1e-6)
    cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    points = [(128 + (x - cx) * 224 / span, 128 - (y - cy) * 224 / span)
              for x, y, _ in vertices]
    faces = []
    for a, b, c in zip(*(iter(model.indices),) * 3, strict=True):
        v1 = tuple(v - u for u, v in zip(vertices[a], vertices[b], strict=True))
        v2 = tuple(v - u for u, v in zip(vertices[a], vertices[c], strict=True))
        nx = v1[1] * v2[2] - v1[2] * v2[1]
        ny = v1[2] * v2[0] - v1[0] * v2[2]
        nz = v1[0] * v2[1] - v1[1] * v2[0]
        length = math.hypot(nx, ny, nz)
        if length:
            light = abs((0.25 * nx + 0.45 * ny + 0.85 * nz) / length)
            faces.append((sum(vertices[i][2] for i in (a, b, c)), a, b, c, light))
    for _, a, b, c, light in sorted(faces, reverse=True):
        shade = int(90 * light)
        draw.polygon([points[i] for i in (a, b, c)], fill=(70 + shade, 92 + shade, 121 + shade))
    image.save(path, format="WEBP", lossless=True)


def _texture_paths(model: Model, model_path: Path, root: Path) -> list[Path]:
    paths, missing = [], []
    for reference in model.textures:
        if not reference:
            continue
        name = PureWindowsPath(reference)
        if name.anchor or any(":" in part or PureWindowsPath(part).is_reserved() for part in name.parts):
            raise ValueError(f"PMX 贴图需要相对路径：{reference}")
        texture = within(root, model_path.parent.joinpath(*name.parts))
        if texture.is_file():
            with Image.open(texture) as image:
                image.verify()
            paths.append(texture)
        else:
            missing.append(reference)
    if missing:
        raise FileNotFoundError(f"缺少 PMX 贴图：{', '.join(missing)}")
    return paths


def import_outfit(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        raise FileExistsError(target)
    with TemporaryDirectory(prefix=".outfit-", dir=target.parent) as temporary:
        work = Path(temporary)
        if source.is_dir():
            root = source.resolve()
            model_path = _select_model(root)
        elif source.suffix.lower() == ".zip":
            root = work / "zip"
            _extract_zip(source, root)
            model_path = _select_model(root)
        elif source.suffix.lower() == ".pmx":
            model_path = source.resolve(strict=True)
            root = model_path.parent
        else:
            raise ValueError("请选择 PMX 文件、模型文件夹或 ZIP")

        model = _read_model(model_path)
        textures = _texture_paths(model, model_path, root)
        vertices = [(v.position.x, v.position.y, v.position.z) for v in model.vertices]
        if not all(math.isfinite(value) for vertex in vertices for value in vertex):
            raise ValueError(f"PMX 顶点坐标无效：{model_path}")
        ready = work / "ready"
        ready.mkdir()
        model_dest = ready / model_path.parent.relative_to(root) / "model.pmx"
        for src in textures:
            dest = ready / src.relative_to(root)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dest)
        model_dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(model_path, model_dest)
        (ready / "outfit.json").write_text(json.dumps({
            "model": model_dest.relative_to(ready).as_posix(),
            "name": model.name or model_path.stem,
        }, ensure_ascii=False), encoding="utf-8")
        (ready / "rig.json").write_text(json.dumps(_rig(model, vertices), ensure_ascii=False),
                                       encoding="utf-8")
        _preview(ready / "preview.webp", model, vertices)
        ready.rename(target)
