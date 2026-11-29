import json
import struct
from pathlib import Path
from zipfile import ZipFile

import pytest
from PIL import Image
from pymeshio import pmx
from pymeshio.common import Vector2, Vector3
from pymeshio.pmx.writer import write_to_file

from phainon_agent.backend.library import CharacterLibrary


def _model(folder: Path) -> Path:
    folder.mkdir()
    model = pmx.Model(name="霜夜")
    model.bones = [pmx.Bone("頭", "head", Vector3(0, 2, 0), -1, 0, 1)]
    model.vertices = [
        pmx.Vertex(point, Vector3(0, 0, 1), Vector2(), pmx.Bdef1(0), 1.0)
        for point in (Vector3(-1, 0, 0), Vector3(1, 0, 0), Vector3(0, 2, 0))
    ]
    model.indices = [0, 1, 2]
    model.textures = ["纹理.png"]
    model.display_slots = []
    path = folder / "霜夜.pmx"
    write_to_file(model, str(path))
    Image.new("RGB", (4, 4), "blue").save(folder / "纹理.png")
    return path


def _card(folder: Path) -> Path:
    path = folder / "card.json"
    path.write_text(json.dumps({
        "spec": "chara_card_v3", "spec_version": "3.0", "data": {"name": "霜夜"},
    }), encoding="utf-8")
    return path


def test_stage_resolves_persisted_pmx_zip_avatar_and_pixel_packs(tmp_path: Path) -> None:
    root = tmp_path / "characters"
    library = CharacterLibrary(root)
    card_id = library.import_card(_card(tmp_path))["card_id"]
    model = _model(tmp_path / "model")
    archive = tmp_path / "outfit.zip"
    with ZipFile(archive, "w") as zip_file:
        for path in model.parent.iterdir():
            zip_file.write(path, f"服装/{path.name}")
    library.import_outfit(card_id, model.parent, "day")
    library.import_outfit(card_id, archive, "night")
    library.select_outfit(card_id, "night")
    source = model.parent / "纹理.png"
    library.bind_avatar(card_id, "neutral", source, crop=(0, 0, 3, 3))
    pixel = tmp_path / "pixel"
    pixel.mkdir()
    (pixel / "sprite.json").write_text('{"sheet":"sheet.png","frames":{}}', encoding="utf-8")
    Image.new("RGBA", (8, 8), "purple").save(pixel / "sheet.png")
    library.bind_pixel(card_id, pixel)
    assert library.stage_assets(card_id)["composer_pet"]["states"]["idle"][0].endswith("/idle_1.gif")
    pet = tmp_path / "pet"
    pet.mkdir()
    (pet / "manifest.json").write_text('{"states":{"idle":{"files":["rest.gif"]}}}', encoding="utf-8")
    Image.new("RGBA", (8, 8), "green").save(pet / "rest.gif")
    library.bind_pet(card_id, pet)
    stage = CharacterLibrary(root).stage_assets(card_id)
    assert stage["outfit_id"] == "night"
    assert [outfit["outfit_id"] for outfit in stage["outfits"]] == ["day", "night"]
    assert stage["rig"]["bone_aliases"] == {"head": "頭"}
    assert stage["rig"]["bounds"] == {"min": [-1, 0, 0], "max": [1, 2, 0]}
    assert stage["pmx_url"].endswith("/night/%E6%9C%8D%E8%A3%85/model.pmx")
    with Image.open(root / card_id / "mmd/outfits/night/preview.webp") as image:
        assert image.getbbox()
    assert stage["avatar"]["emotions"]["neutral"]["preview_96_url"].endswith("/neutral/96.png")
    with Image.open(root / card_id / "avatar/emotions/neutral/44.png") as preview:
        assert preview.size == (44, 44)
    assert stage["pixel"]["sheet_url"].endswith("/sheet.png")
    assert stage["composer_pet"]["states"]["idle"][0].startswith("phainon-asset://localhost/characters/")
    assert stage["composer_pet"]["states"]["idle"][0].endswith("/rest.gif")
    assert CharacterLibrary(root).list_cards()[0]["card_id"] == card_id


def test_import_outfit_with_four_extended_uv_channels(tmp_path: Path) -> None:
    library = CharacterLibrary(tmp_path / "characters")
    card_id = library.import_card(_card(tmp_path))["card_id"]
    model = _model(tmp_path / "model")
    data = bytearray(model.read_bytes())
    struct.pack_into("<f", data, 4, 2.1)
    data[10] = 4  # 扩展 UV 通道数
    offset = 9 + data[8]
    for _ in range(4):
        offset += 4 + struct.unpack_from("<i", data, offset)[0]
    vertex_count, = struct.unpack_from("<i", data, offset)
    offset += 4
    for _ in range(vertex_count):
        uv_end = offset + 32  # 位置、法线和基础 UV 之后，BDEF1 权重之前
        extra_uv = struct.pack("<16f", *range(16))
        qdef = struct.pack("<5B4f", 4, 0, 0, 0, 0, 1, 0, 0, 0)
        data[uv_end:uv_end + 2] = extra_uv + qdef
        offset = uv_end + len(extra_uv) + len(qdef) + 4  # 保留描边倍率

    # 夹具以空 morph、显示组、刚体和关节段结尾。翻转 morph 引用后面的口型。
    data[-16:-12] = (
        struct.pack("<i", 2)
        + struct.pack("<i8siBBiBf", 8, "flip".encode("utf-16-le"), 0, 4, 9, 1, 1, 1)
        + struct.pack("<i2siBBiB3f", 2, "あ".encode("utf-16-le"), 0, 3, 1, 1, 0, 0, -1, 0)
    )
    data.extend(struct.pack("<i", 0))  # PMX 2.1 空软体段
    model.write_bytes(data)

    library.import_outfit(card_id, model, "extended-uv")
    library.select_outfit(card_id, "extended-uv")
    stage = library.stage_assets(card_id)
    assert stage["rig"]["bone_aliases"] == {"head": "頭"}
    assert stage["rig"]["viseme_morphs"] == {"a": "あ"}
    assert stage["rig"]["bounds"] == {"min": [-1, 0, 0], "max": [1, 2, 0]}


def test_validation_keeps_invalid_outfits_out_of_stage(tmp_path: Path) -> None:
    library = CharacterLibrary(tmp_path / "characters")
    card_id = library.import_card(_card(tmp_path))["card_id"]
    model = _model(tmp_path / "model")
    (model.parent / "纹理.png").unlink()
    with pytest.raises(FileNotFoundError, match="纹理.png"):
        library.import_outfit(card_id, model, "missing")
    archive = tmp_path / "outside.zip"
    with ZipFile(archive, "w") as zip_file:
        zip_file.write(model, "../escaped.pmx")
    with pytest.raises(ValueError, match="escaped.pmx"):
        library.import_outfit(card_id, archive, "outside")
    assert library.stage_assets(card_id)["outfits"] == []
    assert not list(tmp_path.rglob("escaped.pmx"))
