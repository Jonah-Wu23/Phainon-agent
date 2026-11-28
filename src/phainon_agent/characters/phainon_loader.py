from dataclasses import dataclass
from importlib.resources import files
from importlib.resources.abc import Traversable
from pathlib import Path, PurePosixPath

import yaml

_CONFIG_PATH = PurePosixPath("config/characters/phainon")
_PUBLIC_WORLDBOOK = "worldbook_tier1_public.yaml"
_TRUTH_WORLDBOOK = "worldbook_tier2_truth.yaml"
_TIMELINE_WORLDBOOKS = {
    "pre34": (_PUBLIC_WORLDBOOK,),
    "v36_khaslana": (_PUBLIC_WORLDBOOK, _TRUTH_WORLDBOOK),
}


@dataclass(frozen=True)
class WorldbookEntry:
    id: str
    title: str
    keys: tuple[str, ...]
    content: str
    constant: bool = False
    secondary_keys: tuple[str, ...] = ()
    selective: bool = False
    selective_logic: int = 0
    case_sensitive: bool = False
    use_regex: bool = False
    match_whole_words: bool = False
    position: str | None = None
    depth: int | None = None
    role: str = "system"
    insertion_order: int = 0


@dataclass(frozen=True)
class Worldbook:
    tier: int
    scope: str
    entries: tuple[WorldbookEntry, ...]
    scan_depth: int | None = None
    token_budget: int | None = None
    recursive_scanning: bool = False


@dataclass(frozen=True)
class PhainonProfile:
    timeline_id: str
    persona_prompt: str
    assistant_prompt: str
    default_theme: str
    worldbooks: tuple[Worldbook, ...]
    post_history_instructions: str
    character_id: str = "phainon"
    name: str = "白厄"
    theme: dict[str, str] | None = None
    first_mes: str = ""
    alternate_greetings: tuple[str, ...] = ()


def _default_config_dir() -> Traversable:
    source_root = Path(__file__).resolve().parents[3]
    if (source_root / "pyproject.toml").is_file():
        return source_root.joinpath(*_CONFIG_PATH.parts)
    return files("phainon_agent.config").joinpath("characters").joinpath("phainon")


def _resource_name(reference: str, suffix: str) -> str:
    path = PurePosixPath(reference)
    if path.parent != _CONFIG_PATH or path.suffix != suffix:
        raise ValueError(f"Invalid Phainon resource: {reference!r}")
    return path.name


def _load_worldbook(path: Traversable) -> Worldbook:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    return Worldbook(
        tier=data["tier"],
        scope=data["scope"],
        entries=tuple(
            WorldbookEntry(entry["id"], entry["title"], tuple(entry["keys"]), entry["content"])
            for entry in data["entries"]
        ),
    )


def load_ancient_machine_prompt() -> str:
    return _default_config_dir().joinpath("assistant_ancient_machine.md").read_text(encoding="utf-8")


def load_phainon(
    timeline_id: str | None = None, *, config_dir: Path | None = None
) -> PhainonProfile:
    """读取一条时间线；调用方把 PHI 放在对话历史之后的最高优先指令位置。"""
    root = _default_config_dir() if config_dir is None else config_dir
    manifest = yaml.safe_load(root.joinpath("character.yaml").read_text(encoding="utf-8"))
    selected = manifest["default_timeline"] if timeline_id is None else timeline_id
    if selected not in _TIMELINE_WORLDBOOKS:
        raise ValueError(f"Unknown Phainon timeline: {selected!r}")
    timeline = manifest["character"]["timelines"][selected]

    worldbook_names = tuple(_resource_name(ref, ".yaml") for ref in timeline["worldbook_files"])
    # 读取前校验清单，防止配置失误让 pre34 打开 Tier 2 文件。
    if worldbook_names != _TIMELINE_WORLDBOOKS[selected]:
        raise ValueError(
            f"Invalid worldbook list for Phainon timeline {selected!r}: {worldbook_names}"
        )

    def prompt(reference: str) -> str:
        return root.joinpath(_resource_name(reference, ".md")).read_text(encoding="utf-8")

    return PhainonProfile(
        timeline_id=selected,
        persona_prompt=prompt(timeline["prompt_file"]),
        assistant_prompt=prompt(manifest["assistant"]["prompt_file"]),
        default_theme=timeline["default_theme"],
        worldbooks=tuple(_load_worldbook(root.joinpath(name)) for name in worldbook_names),
        post_history_instructions=prompt(timeline["phi_file"]),
    )
