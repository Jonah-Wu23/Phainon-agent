import base64
import json
from copy import deepcopy
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Any

import png

_V2 = "chara_card_v2"
_V3 = "chara_card_v3"
_PNG_KEYS = {_V2: b"chara", _V3: b"ccv3"}


def merge_fields(base: dict[str, Any], updates: dict[str, Any]) -> dict[str, Any]:
    merged = deepcopy(base)
    for key, value in updates.items():
        old = merged.get(key)
        merged[key] = (merge_fields(old, value) if isinstance(old, dict) and isinstance(value, dict)
                       else deepcopy(value))
    return merged


def _card_keyword(chunk: tuple[bytes, bytes]) -> bytes | None:
    kind, content = chunk
    key, separator, _ = content.partition(b"\0")
    return key if kind == b"tEXt" and separator and key in _PNG_KEYS.values() else None


@dataclass(frozen=True, slots=True)
class CharacterCard:
    payload: dict[str, Any]
    avatar_png: bytes | None = None

    def __post_init__(self) -> None:
        if self.payload.get("spec") not in _PNG_KEYS:
            raise ValueError(f"Unsupported character card spec: {self.payload.get('spec')!r}")
        data = self.payload.get("data")
        if not isinstance(data, dict) or not isinstance(data.get("name"), str) or not data["name"]:
            raise ValueError("Character card requires a non-empty data.name")

    @property
    def name(self) -> str:
        return self.payload["data"]["name"]

    @property
    def spec(self) -> str:
        return self.payload["spec"]

    @property
    def phainon_extension(self) -> dict[str, Any]:
        extensions = self.payload["data"].get("extensions", {})
        extension = extensions.get("phainon_agent", {}) if isinstance(extensions, dict) else {}
        if not isinstance(extension, dict):
            raise ValueError("data.extensions.phainon_agent must be an object")
        return deepcopy(extension)

    def with_phainon_extension(self, updates: dict[str, Any]) -> "CharacterCard":
        payload = deepcopy(self.payload)
        extensions = payload["data"].setdefault("extensions", {})
        extensions["phainon_agent"] = merge_fields(self.phainon_extension, updates)
        return CharacterCard(payload, self.avatar_png)


def load_card_json(data: str | bytes) -> CharacterCard:
    payload = json.loads(data)
    if not isinstance(payload, dict):
        raise ValueError("Character card must be a JSON object")
    return CharacterCard(payload)


def dump_card_json(card: CharacterCard) -> str:
    return json.dumps(card.payload, ensure_ascii=False, allow_nan=False, indent=2)


def read_png_card(data: bytes) -> CharacterCard:
    texts = {
        key: content.partition(b"\0")[2]
        for chunk in png.Reader(bytes=data).chunks()
        if (key := _card_keyword(chunk)) is not None
        for _, content in (chunk,)
    }
    for spec in (_V3, _V2):
        if (text := texts.get(_PNG_KEYS[spec])) is not None:
            card = load_card_json(base64.b64decode(text, validate=True).decode("utf-8"))
            if card.spec != spec:
                raise ValueError(f"PNG card keyword does not match spec {card.spec!r}")
            return CharacterCard(card.payload, avatar_png=data)
    raise ValueError("PNG character card requires chara or ccv3 text metadata")


def write_png_card(card: CharacterCard, avatar_png: bytes | None = None) -> bytes:
    avatar = card.avatar_png if avatar_png is None else avatar_png
    if avatar is None:
        raise ValueError("PNG export requires a PNG avatar")
    chunks = list(png.Reader(bytes=avatar).chunks())
    metadata = _PNG_KEYS[card.spec] + b"\0" + base64.b64encode(dump_card_json(card).encode("utf-8"))
    output = BytesIO()
    png.write_chunks(output, [chunks[0], (b"tEXt", metadata), *(
        chunk for chunk in chunks[1:] if _card_keyword(chunk) is None
    )])
    return output.getvalue()


def decode_card(data: bytes, suffix: str) -> CharacterCard:
    match suffix.lower():
        case ".json":
            return load_card_json(data)
        case ".png":
            return read_png_card(data)
        case _:
            raise ValueError(f"Unsupported character card file suffix: {suffix}")


def load_card(path: Path) -> CharacterCard:
    return decode_card(path.read_bytes(), path.suffix)


def save_card(card: CharacterCard, path: Path, *, avatar_png: bytes | None = None) -> None:
    match path.suffix.lower():
        case ".json":
            path.write_text(dump_card_json(card), encoding="utf-8")
        case ".png":
            path.write_bytes(write_png_card(card, avatar_png))
        case _:
            raise ValueError(f"Unsupported character card file: {path}")
