from dataclasses import dataclass
from importlib.resources.abc import Traversable
from pathlib import Path

import yaml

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
class CharacterProfile:
    timeline_id: str
    persona_prompt: str
    assistant_prompt: str
    default_theme: str
    worldbooks: tuple[Worldbook, ...]
    post_history_instructions: str
    character_id: str
    name: str
    builtin: bool = False
    memory_realm: str = "shared"
    assistant_name: str = "古代机械"
    theme: dict[str, str] | None = None
    first_mes: str = ""
    alternate_greetings: tuple[str, ...] = ()


def load_worldbook(path: Traversable, *, sealed: bool) -> Worldbook:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    if sealed and data["tier"] != 1:
        raise ValueError(f"封存时间线只允许公开世界书：{path.name}")
    return Worldbook(
        tier=data["tier"],
        scope=data["scope"],
        entries=tuple(
            WorldbookEntry(entry["id"], entry["title"], tuple(entry["keys"]), entry["content"],
                           constant=entry.get("constant") is True)
            for entry in data["entries"]
        ),
    )


def load_ancient_machine_prompt() -> str:
    from .registry import REGISTRY

    return REGISTRY.imported_defaults.assistant_prompt()


def load_phainon(
    timeline_id: str | None = None, *, config_dir: Path | None = None
) -> CharacterProfile:
    from .registry import REGISTRY, BuiltinPack

    if config_dir is not None:
        return BuiltinPack.load(config_dir).profile(timeline_id)
    return REGISTRY.resolve_character("phainon", timeline_id)
