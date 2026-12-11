from base64 import b64decode
from binascii import Error as Base64Error
from os import environ
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any, NotRequired, TypedDict
from uuid import UUID, uuid4

from phainon_agent.characters.asset_paths import asset_id, read_object, relative_asset, within, write_object
from phainon_agent.characters.card_codec import (
    CharacterCard,
    decode_card,
    load_card,
    merge_fields,
    save_card,
)
from phainon_agent.characters.card_profile import (
    IMPORTED_TIMELINE, applicable_theme, profile_from_card,
)
from phainon_agent.characters.mmd_assets import import_outfit
from phainon_agent.characters.phainon_loader import PhainonProfile, load_phainon
from phainon_agent.characters.stage_assets import (
    _IMAGE_SUFFIXES, install_avatar, install_pack, scan_stage, stage_outfits,
)
from phainon_agent.core.execution import ExecutionDriver

_CARD_SUFFIXES = (".png", ".json")
_MAX_AVATAR_BYTES = 16 * 1024 * 1024


class CardSummary(TypedDict):
    card_id: str
    name: str
    spec: str
    has_png: bool
    theme_warning: NotRequired[str]


class DshModel(TypedDict):
    provider: str
    model: str
    display_name: NotRequired[str]
    name: NotRequired[str]
    description: NotRequired[str]
    badge: NotRequired[str]
    input_modalities: NotRequired[list[str]]
    source: NotRequired[str]
    source_version: NotRequired[str]
    registered: NotRequired[bool]
    status: NotRequired[str]
    tools: NotRequired[str]
    error: NotRequired[str]


def _summary(card_id: str, card: CharacterCard) -> CardSummary:
    return {"card_id": card_id, "name": card.name, "spec": card.spec,
            "has_png": card.avatar_png is not None}


class CharacterLibrary:
    def __init__(
        self, root: Path, *, legacy_root: Path | None = None, bundled_root: Path | None = None,
    ) -> None:
        self.root = root.resolve()
        self.legacy_root = legacy_root.resolve() if legacy_root is not None else self.root
        configured = environ.get("PHAINON_BUNDLED_ASSETS")
        default = Path(configured) if configured else Path(__file__).resolve().parents[3] / "assets"
        self.bundled_root = (bundled_root if bundled_root is not None else default).resolve()

    def _bundle(self, character_id: str) -> Path:
        return within(self.root, self.root / asset_id(character_id))

    def _card_path(self, character_id: str) -> Path:
        bundle = self._bundle(character_id)
        for suffix in _CARD_SUFFIXES:
            candidate = within(bundle, bundle / f"card{suffix}")
            if candidate.is_file():
                return candidate
        for suffix in _CARD_SUFFIXES:
            legacy = within(self.legacy_root, self.legacy_root / f"{character_id}{suffix}")
            if legacy.is_file():
                return legacy
        raise FileNotFoundError(f"角色包中没有角色卡：{character_id}")

    def _metadata(self, bundle: Path) -> dict[str, Any]:
        path = within(bundle, bundle / "bundle.meta.json")
        return read_object(path) if path.is_file() else {}

    def _set_bindings(self, bundle: Path, updates: dict[str, Any]) -> None:
        metadata = self._metadata(bundle)
        metadata["bindings"] = merge_fields(metadata.get("bindings", {}), updates)
        write_object(within(bundle, bundle / "bundle.meta.json"), metadata)

    def list_cards(self) -> list[CardSummary]:
        ids: set[str] = set()
        if self.root.is_dir():
            for path in self.root.iterdir():
                if (path.name != "phainon" and not path.name.startswith(".") and path.is_dir()
                        and any((path / f"card{s}").is_file() for s in _CARD_SUFFIXES)):
                    ids.add(path.name)
        if self.legacy_root.is_dir():
            for path in self.legacy_root.iterdir():
                if path.is_file() and path.suffix.lower() in _CARD_SUFFIXES:
                    try:
                        legacy_id = UUID(path.stem).hex
                    except ValueError:
                        continue
                    if path.stem == legacy_id:
                        ids.add(legacy_id)
        cards = [_summary(card_id, load_card(self._card_path(card_id))) for card_id in ids]
        return sorted(cards, key=lambda card: (card["name"].casefold(), card["card_id"]))

    def import_card(self, path: Path) -> CardSummary:
        suffix = path.suffix.lower()
        if suffix not in _CARD_SUFFIXES:
            raise ValueError("请选择 SillyTavern v2/v3 的 JSON 或 PNG 角色卡")
        data = path.read_bytes()
        card = decode_card(data, suffix)
        _, theme_warning = applicable_theme(card.phainon_extension)
        card_id = uuid4().hex
        self.root.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(prefix=".card-", dir=self.root) as temporary:
            ready = Path(temporary) / "ready"
            ready.mkdir()
            (ready / f"card{suffix}").write_bytes(data)
            write_object(ready / "bundle.meta.json", {"source": "sillytavern", "schema_version": 1})
            ready.rename(self._bundle(card_id))
        summary = _summary(card_id, card)
        if theme_warning:
            summary['theme_warning'] = theme_warning
        return summary

    def export_card(self, card_id: str, path: Path, *, avatar_png: bytes | None = None) -> CardSummary:
        source = self._card_path(card_id)
        data = source.read_bytes()
        card = decode_card(data, source.suffix)
        if path.suffix.lower() == source.suffix and avatar_png is None:
            path.write_bytes(data)
        else:
            save_card(card, path, avatar_png=avatar_png)
        return _summary(card_id, card)

    def resolve_character(self, character_id: str, timeline_id: str | None = None) -> PhainonProfile:
        if character_id == "phainon":
            return load_phainon(timeline_id)
        if timeline_id not in (None, IMPORTED_TIMELINE):
            raise ValueError(f"导入角色的时间线为 {IMPORTED_TIMELINE}：{timeline_id}")
        return profile_from_card(load_card(self._card_path(character_id)), character_id)

    def _editable_bundle(self, character_id: str) -> Path:
        bundle = self._bundle(character_id)
        if character_id != "phainon":
            self._card_path(character_id)
        return bundle

    def set_theme(self, character_id: str, theme: dict[str, Any] | None) -> dict[str, Any]:
        if character_id == 'phainon':
            raise ValueError('白厄配色由时间线决定。')
        bundle = self._editable_bundle(character_id)
        metadata = self._metadata(bundle)
        extension = load_card(self._card_path(character_id)).phainon_extension if theme is None else {'theme': theme}
        parsed, warning = applicable_theme(extension)
        if warning:
            raise ValueError(warning)
        if theme is None:
            metadata.pop('theme', None)
        else:
            metadata['theme'] = parsed
        write_object(within(bundle, bundle / 'bundle.meta.json'), metadata)
        return self.stage_assets(character_id)

    def import_outfit(self, character_id: str, source: Path, outfit_id: str | None = None) -> str:
        bundle = self._editable_bundle(character_id)
        outfit_id = asset_id(outfit_id or uuid4().hex)
        import_outfit(source, relative_asset(bundle, f"mmd/outfits/{outfit_id}"))
        return outfit_id

    def select_outfit(
        self, character_id: str, outfit_id: str, timeline_id: str | None = None,
    ) -> dict[str, Any]:
        profile = self.resolve_character(character_id, timeline_id)
        bundle = self._bundle(character_id)
        if outfit_id not in {outfit["outfit_id"] for outfit in stage_outfits(self.root, bundle, self.bundled_root)}:
            raise ValueError(f"角色没有该服装：{outfit_id}")
        metadata = self._metadata(bundle)
        metadata.setdefault("active_outfits", {})[profile.timeline_id] = outfit_id
        write_object(within(bundle, bundle / "bundle.meta.json"), metadata)
        return self.stage_assets(character_id, profile.timeline_id)

    def bind_pixel(self, character_id: str, source: Path) -> dict[str, Any]:
        return self._bind_pack(character_id, source, "sprite_pack", pet=False)

    def bind_pet(self, character_id: str, source: Path) -> dict[str, Any]:
        return self._bind_pack(character_id, source, "composer_pet_pack", pet=True)

    def _bind_pack(self, character_id: str, source: Path, key: str, *, pet: bool) -> dict[str, Any]:
        bundle = self._editable_bundle(character_id)
        relative = f"pixel/{key}/{uuid4().hex}"
        install_pack(source, relative_asset(bundle, relative), pet=pet)
        self._set_bindings(bundle, {"pixel_binding": {key: relative}})
        return self.stage_assets(character_id)

    def bind_avatar(
        self, character_id: str, emotion: str, source: Path,
        *, crop: tuple[int, int, int, int] | None = None,
    ) -> dict[str, Any]:
        bundle = self._editable_bundle(character_id)
        if emotion not in {"neutral", "happy", "gentle", "focused", "surprised", "sad", "worried"}:
            raise ValueError(f"无效的情绪头像名称：{emotion}")
        relative = "avatar/emotions"
        install_avatar(source, relative_asset(bundle, f"{relative}/{emotion}"), crop)
        self._set_bindings(bundle, {"avatar_binding": {"emotion_pack": relative}})
        return self.stage_assets(character_id)

    def bind_avatar_upload(
        self, character_id: str, emotion: str, image: dict[str, Any],
        *, crop: tuple[int, int, int, int] | None = None,
    ) -> dict[str, Any]:
        name, encoded = image.get("name"), image.get("base64")
        if not isinstance(name, str) or not isinstance(encoded, str):
            raise ValueError("头像图片需要文件名和图片内容。")
        suffix = Path(name).suffix.lower()
        if suffix not in _IMAGE_SUFFIXES:
            raise ValueError("不支持此头像图片格式。请选择 PNG、JPG、WebP 或 GIF。")
        too_large = "头像图片不能大于 16 MiB。"
        if len(encoded) > 4 * ((_MAX_AVATAR_BYTES + 2) // 3):
            raise ValueError(too_large)
        try:
            data = b64decode(encoded, validate=True)
        except (Base64Error, ValueError) as cause:
            raise ValueError("头像图片内容无法解码。") from cause
        if len(data) > _MAX_AVATAR_BYTES:
            raise ValueError(too_large)
        if not data:
            raise ValueError("头像图片为空。")
        bundle = self._editable_bundle(character_id)
        bundle.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(prefix=".avatar-upload-", dir=bundle) as temporary:
            source = Path(temporary) / ("source" + suffix)
            source.write_bytes(data)
            return self.bind_avatar(character_id, emotion, source, crop=crop)

    def stage_assets(self, character_id: str = "phainon", timeline_id: str | None = None) -> dict[str, Any]:
        profile = self.resolve_character(character_id, timeline_id)
        bundle = self._bundle(character_id)
        metadata = self._metadata(bundle)
        avatar = within(bundle, bundle / "card.png")
        card_extension = {}
        if character_id != "phainon":
            card_path = self._card_path(character_id)
            card_extension = load_card(card_path).phainon_extension
            if card_path.suffix == ".png" and not avatar.is_file():
                # 旧目录中的 PNG 原样复制到新素材作用域，旧导入记录仍可读取。
                bundle.mkdir(parents=True, exist_ok=True)
                avatar.write_bytes(card_path.read_bytes())
        extension = merge_fields(card_extension, metadata.get("bindings", {}))
        stage = scan_stage(self.root, bundle, self.bundled_root, extension,
                           active_outfit=metadata.get("active_outfits", {}).get(profile.timeline_id),
                           timeline_id=profile.timeline_id, avatar=avatar)
        theme, theme_warning = profile.theme, None
        theme_id = profile.default_theme
        if character_id != 'phainon':
            theme, theme_warning = applicable_theme({'theme': metadata['theme']} if 'theme' in metadata else card_extension)
            theme_id = 'dawncloud_night' if theme and theme['base'] == 'dark' else 'okhema_daylight'
        return {"character_id": character_id, "timeline_id": profile.timeline_id,
                "theme_id": theme_id, "theme": theme, **({'theme_warning': theme_warning} if theme_warning else {}),
                **stage}


def _dsh_model(entry: Any) -> DshModel:
    row: DshModel = {"provider": entry.provider, "model": entry.model}
    for key in ("display_name", "name", "description", "badge", "source", "source_version",
                "status", "tools", "error"):
        value = getattr(entry, key, None)
        if isinstance(value, str) and value:
            row[key] = value
    if getattr(entry, "input_modalities", ()):
        row["input_modalities"] = list(entry.input_modalities)
    if isinstance(getattr(entry, "registered", None), bool):
        row["registered"] = entry.registered
    return row


async def list_dsh_models(driver: ExecutionDriver) -> list[DshModel]:
    seen: set[tuple[str, str]] = set()
    rows: list[DshModel] = []
    for entry in await driver.list_models():
        key = (entry.provider, entry.model)
        if key in seen:
            continue
        seen.add(key)
        rows.append(_dsh_model(entry))
    return rows
