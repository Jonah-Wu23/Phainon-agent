import json
from io import BytesIO
from pathlib import Path

import png
import pytest

from phainon_agent.characters.card_codec import load_card, save_card
from phainon_agent.characters.phainon_loader import load_phainon


@pytest.mark.parametrize(("spec", "version", "keyword"), [
    ("chara_card_v2", "2.0", b"chara"), ("chara_card_v3", "3.0", b"ccv3"),
])
def test_card_round_trip_preserves_unknown_fields_and_avatar_chunks(
    tmp_path: Path, spec: str, version: str, keyword: bytes
) -> None:
    profile = load_phainon()
    payload = {
        "spec": spec,
        "spec_version": version,
        "external_root": ["experimental"],
        "data": {
            "name": "白厄",
            "description": profile.persona_prompt,
            "extensions": {"other_app": {"setting": [True, None]}},
            "character_book": {"entries": [{"extensions": {"other_app": [3, 4]}}]},
        },
    }
    source = tmp_path / "source.json"
    source.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    card = load_card(source).with_phainon_extension({"timeline_id": profile.timeline_id})
    payload["data"]["extensions"]["phainon_agent"] = {"timeline_id": profile.timeline_id}

    raw = BytesIO()
    png.Writer(1, 1, greyscale=True).write(raw, [[255]])
    chunks = list(png.Reader(bytes=raw.getvalue()).chunks())
    chunks.insert(1, (b"tEXt", b"Author\0Phainon Agent"))
    avatar = BytesIO()
    png.write_chunks(avatar, chunks)
    png_path = tmp_path / "export.png"
    save_card(card, png_path, avatar_png=avatar.getvalue())
    exported = list(png.Reader(filename=str(png_path)).chunks())
    assert exported[1][1].startswith(keyword + b"\0")
    assert [exported[0], *exported[2:]] == chunks

    dest = tmp_path / "export.json"
    save_card(load_card(png_path), dest)
    assert json.loads(dest.read_text(encoding="utf-8")) == payload
