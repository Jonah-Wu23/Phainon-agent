from collections.abc import Callable
from dataclasses import dataclass
from importlib.resources import files
from importlib.resources.abc import Traversable
from pathlib import Path, PurePosixPath
from typing import Any

import yaml

from .phainon_loader import CharacterProfile, load_worldbook

DEFAULT_CHARACTER_ID = "phainon"
IMPORTED_TIMELINE = "default"


@dataclass(frozen=True)
class BuiltinPack:
    character_id: str
    root: Traversable
    manifest: dict[str, Any]

    @classmethod
    def load(cls, root: Traversable) -> "BuiltinPack":
        data = yaml.safe_load(root.joinpath("character.yaml").read_text(encoding="utf-8"))
        return cls(data["character"]["id"], root, data)

    @property
    def config(self) -> dict[str, Any]:
        return self.manifest["pack"]

    @property
    def default_timeline(self) -> str:
        return self.manifest["default_timeline"]

    @property
    def name(self) -> str:
        return self.manifest["character"]["name"]

    @property
    def assistant(self) -> dict[str, str]:
        assistant = self.manifest["assistant"]
        return {"id": assistant["id"], "name": assistant["name"]}

    def timeline(self, timeline_id: str) -> dict[str, Any]:
        timelines = self.manifest["character"]["timelines"]
        if timeline_id not in timelines:
            raise ValueError(f"{self.name}没有该时间线：{timeline_id}")
        settings = self.config.get("timeline_settings", {}).get(timeline_id, {})
        return {"memory_realm": "shared", "sealed": False, **timelines[timeline_id], **settings}

    def describe(self) -> dict[str, Any]:
        fields = ("label", "summary", "default_theme", "memory_realm", "sealed")
        timelines = {key: self.timeline(key) for key in self.manifest["character"]["timelines"]}
        return {
            "character_id": self.character_id, "name": self.name, "builtin": True,
            "default_timeline": self.default_timeline, "assistant": self.assistant,
            "timelines": [
                {"id": timeline_id, **{key: timeline[key] for key in fields}}
                for timeline_id, timeline in timelines.items()
            ],
        }

    def resource(self, reference: str, suffix: str) -> Traversable:
        path = PurePosixPath(reference)
        prefix = PurePosixPath("config/characters") / self.character_id
        if path.parent != prefix or path.suffix != suffix:
            raise ValueError(f"无效的角色资料路径：{reference!r}")
        return self.root.joinpath(path.name)

    def assistant_prompt(self) -> str:
        return self.resource(self.manifest["assistant"]["prompt_file"], ".md").read_text(encoding="utf-8")

    def profile(self, timeline_id: str | None) -> CharacterProfile:
        selected = self.default_timeline if timeline_id is None else timeline_id
        timeline = self.timeline(selected)
        references = timeline["worldbook_files"]
        if timeline["sealed"] and set(references).intersection(self.config.get("sealed_worldbooks", ())):
            raise ValueError(f"封存时间线引用了保留世界书：{self.character_id}/{selected}")
        return CharacterProfile(
            timeline_id=selected, character_id=self.character_id, name=self.name,
            builtin=True, memory_realm=timeline["memory_realm"],
            persona_prompt=self.resource(timeline["prompt_file"], ".md").read_text(encoding="utf-8"),
            assistant_prompt=self.assistant_prompt(), default_theme=timeline["default_theme"],
            assistant_name=self.manifest["assistant"].get("short_name", self.assistant["name"]),
            worldbooks=tuple(
                load_worldbook(self.resource(reference, ".yaml"), sealed=timeline["sealed"])
                for reference in references
            ),
            post_history_instructions=self.resource(timeline["phi_file"], ".md").read_text(encoding="utf-8"),
        )


class CharacterRegistry:
    def __init__(self, root: Traversable) -> None:
        self.builtins: dict[str, BuiltinPack] = {}
        for child in sorted(root.iterdir(), key=lambda item: item.name):
            if child.joinpath("character.yaml").is_file():
                pack = BuiltinPack.load(child)
                if pack.character_id != child.name or pack.character_id in self.builtins:
                    raise ValueError(f"角色标识与清单目录冲突：{child.name}")
                self.builtins[pack.character_id] = pack
        self.imported_defaults, = (
            pack for pack in self.builtins.values() if pack.config.get("imported_surface_defaults")
        )

    def resolve_character(
        self, character_id: str, timeline_id: str | None = None, *,
        load_card_profile: Callable[[str], CharacterProfile] | None = None,
    ) -> CharacterProfile:
        if pack := self.builtins.get(character_id):
            return pack.profile(timeline_id)
        if load_card_profile is None:
            raise ValueError("请加载本会话绑定的角色卡")
        if timeline_id not in (None, IMPORTED_TIMELINE):
            raise ValueError(f"导入角色的时间线为 {IMPORTED_TIMELINE}：{timeline_id}")
        return load_card_profile(character_id)


def _config_root() -> Traversable:
    source_root = Path(__file__).resolve().parents[3]
    if (source_root / "pyproject.toml").is_file():
        return source_root / "config" / "characters"
    return files("phainon_agent.config").joinpath("characters")


REGISTRY = CharacterRegistry(_config_root())
