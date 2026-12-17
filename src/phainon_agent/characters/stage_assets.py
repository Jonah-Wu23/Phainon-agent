import math
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from PIL import Image, ImageOps

from .asset_paths import asset_url, read_object, relative_asset, within
from .registry import BuiltinPack

_IMAGE_SUFFIXES = {".png", ".gif", ".webp", ".apng", ".jpeg", ".jpg"}


def _file(path: Path) -> Path:
    if not path.is_file():
        raise FileNotFoundError(path)
    return path


def _image(path: Path) -> None:
    with Image.open(path) as image:
        image.verify()


def _choose_file(root: Path, path: Path | None) -> Path | None:
    return within(root, path) if path is not None and path.is_file() else None


def outfit_assets(
    asset_root: Path, bundle: Path, scope: str = "characters", *,
    directory: str = "mmd/outfits", manifest_required: bool = False,
) -> list[dict[str, Any]]:
    outfits = relative_asset(bundle, directory)
    if not outfits.is_dir():
        return []
    assets = []
    for folder in sorted(outfits.iterdir()):
        if not folder.is_dir() or folder.name.startswith("."):
            continue
        folder = within(outfits, folder)
        info = within(folder, folder / "outfit.json")
        if manifest_required and not info.is_file():
            continue
        config = read_object(info) if info.is_file() else {}
        model = _file(relative_asset(folder, config.get("model", "model.pmx")))
        rig = _file(within(folder, folder / "rig.json"))
        preview = _choose_file(folder, folder / "preview.webp")
        assets.append({
            "outfit_id": folder.name, "name": config.get("name", folder.name),
            "pmx_url": asset_url(scope, asset_root, model),
            "rig_url": asset_url(scope, asset_root, rig), "rig": read_object(rig),
            "preview_url": asset_url(scope, asset_root, preview) if preview else None,
        })
    return assets


def stage_outfits(root: Path, bundle: Path, bundled_root: Path, builtin: BuiltinPack | None) -> list[dict[str, Any]]:
    merged = {}
    if builtin is not None:
        packaged = relative_asset(bundled_root, f"characters/{builtin.character_id}")
        for item in (
            *outfit_assets(bundled_root, packaged, "bundled"),
            *outfit_assets(bundled_root, packaged, "bundled", directory="models", manifest_required=True),
        ):
            merged[item["outfit_id"]] = item
    merged.update({item["outfit_id"]: item for item in outfit_assets(root, bundle)})
    return [merged[outfit_id] for outfit_id in sorted(merged)]


def _sprite_files(root: Path) -> tuple[Path, Path]:
    manifest = _file(within(root, root / "sprite.json"))
    data = read_object(manifest)
    sheet = _file(relative_asset(root, data.get("sheet", "sheet.png")))
    if sheet.suffix.lower() != ".png":
        raise ValueError(f"像素精灵表需要 PNG：{sheet}")
    return manifest, sheet


def _pet_files(root: Path) -> tuple[Path, dict[str, list[Path]]]:
    manifest = _file(within(root, root / "manifest.json"))
    states = read_object(manifest)["states"]
    if not isinstance(states, dict) or not states:
        raise ValueError(f"宠物清单需要状态列表：{manifest}")
    result = {}
    for state, definition in states.items():
        files = definition["files"]
        if not isinstance(files, list) or not files:
            raise ValueError(f"宠物状态需要图片：{state}")
        result[state] = [_file(relative_asset(root, item)) for item in files]
    return manifest, result


def _avatar_entries(
    root: Path, root_scope: Path, scope: str = "characters",
) -> dict[str, dict[str, str]]:
    if not root.is_dir():
        return {}
    entries = {}
    for path in sorted(root.iterdir()):
        if path.name.startswith("."):
            continue
        path = within(root, path)
        if path.is_file() and path.suffix.lower() in _IMAGE_SUFFIXES:
            entries[path.stem] = {"url": asset_url(scope, root_scope, path)}
        elif path.is_dir():
            sources = [asset for asset in path.glob("source.*")
                       if asset.is_file() and asset.suffix.lower() in _IMAGE_SUFFIXES]
            if len(sources) != 1:
                raise ValueError(f"情绪头像需要一张原图：{path}")
            paths = {"url": sources[0], "preview_96_url": path / "96.png",
                     "preview_44_url": path / "44.png"}
            entries[path.name] = {
                key: asset_url(scope, root_scope, _file(within(path, asset)))
                for key, asset in paths.items()
            }
    return entries


def scan_stage(
    root: Path, bundle: Path, bundled_root: Path, extension: dict[str, Any], *,
    active_outfit: str | None, timeline_id: str, avatar: Path | None, builtin: BuiltinPack | None,
    surface_defaults: BuiltinPack,
) -> dict[str, Any]:
    def pack(binding: dict[str, Any], key: str, default: str) -> Path | None:
        configured = binding.get(key)
        path = relative_asset(bundle, configured or default)
        if path.is_dir():
            return path
        if configured:
            raise FileNotFoundError(path)
        return None

    def built_in(relative: str) -> Path:
        owner = surface_defaults.character_id
        bundled = relative_asset(bundled_root, f"characters/{owner}/{relative}")
        installed = relative_asset(root, f"{owner}/{relative}")
        return installed if installed.is_dir() else bundled

    def package_url(path: Path) -> str:
        if path.is_relative_to(root.resolve()):
            return asset_url("characters", root, path)
        return asset_url("bundled", bundled_root, path)

    pixel_binding = extension.get("pixel_binding") or {}
    sprite_pack = pack(pixel_binding, "sprite_pack", "pixel")
    if sprite_pack is None or not (sprite_pack / "sprite.json").is_file():
        if pixel_binding.get("sprite_pack"):
            raise FileNotFoundError(sprite_pack / "sprite.json")
        sprite_pack = built_in("pixel")
    sprite = None
    if (sprite_pack / "sprite.json").is_file():
        sprite_manifest, sprite_sheet = _sprite_files(sprite_pack)
        sprite = {"manifest_url": package_url(sprite_manifest), "sheet_url": package_url(sprite_sheet)}

    pet_pack = pack(pixel_binding, "composer_pet_pack", "pixel/composer_pet")
    if pet_pack is None:
        pet_pack = built_in("pixel/composer_pet")
    pet = None
    if pet_pack.is_dir():
        pet_manifest, pet_states = _pet_files(pet_pack)
        pet = {"manifest_url": package_url(pet_manifest), "states": {
            state: [package_url(path) for path in files] for state, files in pet_states.items()
        }}

    avatar_pack = pack(extension.get("avatar_binding") or {}, "emotion_pack", "avatar/emotions")
    built_in_bundle = relative_asset(bundled_root, f"characters/{builtin.character_id}") if builtin else None
    emotions = (_avatar_entries(relative_asset(built_in_bundle, "avatar/emotions"), bundled_root, "bundled")
                if built_in_bundle is not None else {})
    local_emotions = relative_asset(bundle, "avatar/emotions")
    emotions.update(_avatar_entries(local_emotions, root))
    if avatar_pack is not None and avatar_pack != local_emotions:
        emotions.update(_avatar_entries(avatar_pack, root))
    outfits = stage_outfits(root, bundle, bundled_root, builtin)
    outfits_by_id = {item["outfit_id"]: item for item in outfits}
    mmd = extension.get("mmd_binding") or {}
    chosen = active_outfit or mmd.get("active_outfit_id")
    if chosen is None and builtin and timeline_id in outfits_by_id:
        chosen = timeline_id
    selected = outfits_by_id.get(chosen) or outfits_by_id.get("default") or next(iter(outfits), None)
    rig = dict(selected["rig"]) if selected else None
    if rig is not None:
        if bone_profile := mmd.get("bone_profile"):
            rig["bone_profile"] = bone_profile
        if (camera_offset := mmd.get("camera_offset")) is not None:
            if (not isinstance(camera_offset, list) or len(camera_offset) != 3
                    or not all(type(x) in (int, float) and math.isfinite(x) for x in camera_offset)):
                raise ValueError("MMD 相机偏移需要三个有限数值")
            rig["camera_offset"] = camera_offset
    motion = _choose_file(bundle, bundle / "mmd" / "motion-manifest.json")
    if motion is None and built_in_bundle is not None:
        motion = next((
            path for directory in ("motions", "mmd")
            if (path := _choose_file(built_in_bundle, built_in_bundle / directory / "motion-manifest.json"))
        ), None)
    if motion:
        read_object(motion)
    avatar = _choose_file(bundle, avatar)
    gallery = {} if built_in_bundle is None else _avatar_entries(
        relative_asset(built_in_bundle, "easel/gallery"), bundled_root, "bundled",
    )
    return {
        "outfit_id": selected["outfit_id"] if selected else None,
        "outfits": outfits, "pmx_url": selected["pmx_url"] if selected else None,
        "rig_url": selected["rig_url"] if selected else None,
        "rig": rig,
        "motion_manifest_url": package_url(motion) if motion else None,
        "pixel": sprite, "composer_pet": pet,
        "gallery": {key: value["url"] for key, value in gallery.items()},
        "avatar": {"static_url": asset_url("characters", root, avatar) if avatar else None,
                   "emotions": emotions},
    }


def workshop_assets(
    bundled_root: Path, pack: BuiltinPack,
) -> dict[str, Any] | None:
    folder = relative_asset(bundled_root, f"characters/{pack.character_id}/workshop")
    if not folder.is_dir():
        return None
    requirements = {"room": "room.json", "choreography": "choreography.json", "routines": "routines.json"}
    return {
        **{f"{key}_url": asset_url("bundled", bundled_root, relative_asset(folder, filename))
           for key, filename in requirements.items()},
        "assistant_rig": pack.config["workshop_rig"],
    }


def install_pack(source: Path, target: Path, *, pet: bool = False) -> None:
    source = source.resolve(strict=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        raise FileExistsError(target)
    if pet:
        manifest, by_state = _pet_files(source)
        images = {path for files in by_state.values() for path in files}
    else:
        manifest, sheet = _sprite_files(source)
        images = {sheet}
    with TemporaryDirectory(prefix=".pack-", dir=target.parent) as temporary:
        ready = Path(temporary) / "ready"
        ready.mkdir()
        for path in images:
            _image(path)
        for path in images | {manifest}:
            copy = ready / path.relative_to(source)
            copy.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, copy)
        ready.rename(target)


def install_avatar(
    source: Path, target: Path, crop: tuple[int, int, int, int] | None,
) -> None:
    if source.suffix.lower() not in _IMAGE_SUFFIXES:
        raise ValueError(f"情绪头像需要图像文件：{source}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".avatar-", dir=target.parent) as temporary:
        ready = Path(temporary) / "ready"
        ready.mkdir()
        with Image.open(source) as image:
            frame = ImageOps.exif_transpose(image).convert("RGBA")
            if crop is not None:
                x0, y0, x1, y1 = crop
                if not (0 <= x0 < x1 <= frame.width and 0 <= y0 < y1 <= frame.height):
                    raise ValueError("头像裁切区域超出源图范围")
                frame = frame.crop(crop)
            for size in (96, 44):
                ImageOps.fit(frame, (size, size), Image.Resampling.LANCZOS).save(ready / f"{size}.png")
        shutil.copyfile(source, ready / f"source{source.suffix.lower()}")
        backup = Path(temporary) / "previous"
        if target.exists():
            target.rename(backup)
        try:
            ready.rename(target)
        except OSError:
            if backup.exists():
                backup.rename(target)
            raise
