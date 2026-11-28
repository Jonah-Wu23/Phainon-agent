import json
from io import BytesIO
from pathlib import Path

import png
import pytest

from phainon_agent.backend.library import CharacterLibrary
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


def test_resolve_imported_worldbook_phi_and_theme_without_changing_card(tmp_path: Path) -> None:
    card = tmp_path / "霜夜.json"
    card.write_text(json.dumps({
        "spec": "chara_card_v3", "spec_version": "3.0", "data": {
            "name": "霜夜", "description": "{{char}}住在雪山。", "first_mes": "请进。",
            "post_history_instructions": "沿用敬语。",
            "extensions": {"phainon_agent": {
                "assistant_id": "someone_else", "theme": {"base": "dark", "accent": "#D2E5FD"},
            }, "other_app": {"opacity": [0.5, None]}},
            "character_book": {"scan_depth": 3, "entries": [
                {"id": 4, "content": "篝火不会熄灭。", "keys": ["篝火"], "enabled": True,
                 "extensions": {"position": 4, "depth": 2, "role": 1, "third_party": "keep"}},
                {"content": "未启用条目", "enabled": False},
            ]},
        },
    }, ensure_ascii=False), encoding="utf-8")
    root = tmp_path / "characters"
    card_id = CharacterLibrary(root).import_card(card)["card_id"]
    library = CharacterLibrary(root)
    profile = library.resolve_character(card_id)
    assert profile.name == "霜夜"
    assert profile.timeline_id == "default"
    assert profile.theme == {"base": "dark", "accent": "#D2E5FD"}
    assert "霜夜住在雪山。" in profile.persona_prompt
    assert profile.first_mes == "请进。"
    assert profile.post_history_instructions == "沿用敬语。"
    assert profile.assistant_prompt == load_phainon().assistant_prompt
    book, = profile.worldbooks
    assert book.scan_depth == 3
    entry, = book.entries
    assert (entry.keys, entry.position, entry.depth, entry.role) == (("篝火",), "atDepth", 2, "user")
    exported = tmp_path / "export.json"
    library.export_card(card_id, exported)
    assert exported.read_bytes() == card.read_bytes()
