from pathlib import Path
from shutil import copy2

from phainon_agent.characters.phainon_loader import load_phainon

CONFIG = Path(__file__).resolve().parents[2] / "config" / "characters" / "phainon"


def test_pre34_loads_with_only_real_public_resources(tmp_path: Path) -> None:
    for name in (
        "character.yaml",
        "persona_pre34.md",
        "assistant_ancient_machine.md",
        "worldbook_tier1_public.yaml",
        "anti_slop_phi.md",
    ):
        copy2(CONFIG / name, tmp_path)

    profile = load_phainon(config_dir=tmp_path)

    assert profile.timeline_id == "pre34"
    assert profile.default_theme == "okhema_daylight"
    assert profile.persona_prompt == (CONFIG / "persona_pre34.md").read_text(encoding="utf-8")
    assert [book.tier for book in profile.worldbooks] == [1]
    assert profile.worldbooks[0].entries[0].id == "aedes_elysiae"
    assert profile.post_history_instructions == (CONFIG / "anti_slop_phi.md").read_text(
        encoding="utf-8"
    )
    assert profile.post_history_instructions not in profile.persona_prompt
    assert profile == load_phainon()


def test_v36_loads_its_own_persona_and_both_real_worldbooks() -> None:
    profile = load_phainon("v36_khaslana")

    assert profile.timeline_id == "v36_khaslana"
    assert profile.default_theme == "dawncloud_night"
    assert profile.persona_prompt == (CONFIG / "persona_36_khaslana.md").read_text(encoding="utf-8")
    assert profile.assistant_prompt == (CONFIG / "assistant_ancient_machine.md").read_text(
        encoding="utf-8"
    )
    assert [book.tier for book in profile.worldbooks] == [1, 2]
    assert profile.worldbooks[1].entries[0].id == "scepter_delta_me13"
    assert profile.post_history_instructions == (CONFIG / "anti_slop_phi.md").read_text(
        encoding="utf-8"
    )
    assert profile.post_history_instructions not in profile.persona_prompt
