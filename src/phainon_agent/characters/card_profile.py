from typing import Any

from .card_codec import CharacterCard
from .phainon_loader import CharacterProfile, Worldbook, WorldbookEntry, load_ancient_machine_prompt
from .registry import IMPORTED_TIMELINE

_POSITIONS = {0: "before_char", 1: "after_char", 4: "atDepth"}
_ROLES = {0: "system", 1: "user", 2: "assistant"}
_THEME_COLORS = ("accent", "accent_2", "shade")


def read_theme(extension: dict[str, Any]) -> dict[str, str] | None:
    theme = extension.get("theme")
    if theme is None:
        return None
    if not isinstance(theme, dict) or theme.get("base", "light") not in ("light", "dark"):
        raise ValueError("主题需要有效的 light 或 dark 底色")
    result = {"base": theme.get("base", "light")}
    for key in _THEME_COLORS:
        if key not in theme:
            continue
        color = theme[key]
        if (not isinstance(color, str) or len(color) != 7 or not color.startswith("#")
                or any(ch not in "0123456789abcdefABCDEF" for ch in color[1:])):
            raise ValueError(f"主题颜色 {key} 需要 #RRGGBB 格式")
        result[key] = color
    require_theme_contrast(result)
    return result


# 对应信纸 --paper、--ink、--link 与主按钮 --send-ink。
_PAPER_COLORS = {
    'light': ('#f4efe3', '#22303c', '#2f6492', '#ffffff'),
    'dark': ('#282b3a', '#f2eee8', '#6fa6cf', '#282b3a'),
}


def _luminance(color: str) -> float:
    channels = (int(color[i:i + 2], 16) / 255 for i in (1, 3, 5))
    linear = (c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels)
    return sum(c * weight for c, weight in zip(linear, (0.2126, 0.7152, 0.0722), strict=True))


def require_theme_contrast(theme: dict[str, str]) -> None:
    paper, ink, link, button_ink = _PAPER_COLORS[theme['base']]
    button = theme.get('accent', link)
    failures = []
    for label, foreground, background in (
        ('正文 / 信纸', ink, paper), ('按钮文字 / 主色', button_ink, button),
    ):
        low, high = sorted((_luminance(foreground), _luminance(background)))
        ratio = (high + 0.05) / (low + 0.05)
        if ratio < 4.5:
            failures.append(f'{label}（{foreground} / {background}）：{ratio:.3f}:1')
    if failures:
        raise ValueError('对比度须达到 4.5:1。' + '；'.join(failures))


def applicable_theme(extension: dict[str, Any]) -> tuple[dict[str, str] | None, str | None]:
    try:
        return read_theme(extension), None
    except ValueError as cause:
        return None, f'配色未应用。{cause} 请修正后保存。'


def _text(value: object) -> str:
    return value if isinstance(value, str) else ""


def _strings(value: object) -> tuple[str, ...]:
    return tuple(item for item in value if isinstance(item, str)) if isinstance(value, list) else ()


def _integer(value: object) -> int | None:
    return value if type(value) is int else None


def _entry(raw: dict[str, Any], index: int, char_name: str) -> WorldbookEntry:
    ext = raw.get("extensions") or {}
    position = ext.get("position", raw.get("position", "after_char"))
    if type(position) is int:
        position = _POSITIONS.get(position)
    role = ext.get("role", raw.get("role", "system"))
    if type(role) is int:
        role = _ROLES.get(role)
    depth = _integer(ext.get("depth", raw.get("depth", 4)))
    return WorldbookEntry(
        id=str(raw.get("id", f"entry-{index}")),
        title=_text(raw.get("name")) or _text(raw.get("comment")),
        keys=_strings(raw.get("keys")),
        content=_text(raw.get("content")).replace("{{char}}", char_name),
        constant=raw.get("constant") is True,
        secondary_keys=_strings(raw.get("secondary_keys")),
        selective=raw.get("selective") is True,
        selective_logic=_integer(ext.get("selectiveLogic", raw.get("selective_logic"))) or 0,
        case_sensitive=ext.get("case_sensitive", raw.get("case_sensitive")) is True,
        use_regex=raw.get("use_regex") is True,
        match_whole_words=ext.get("match_whole_words", raw.get("match_whole_words")) is True,
        position=position if position in ("before_char", "after_char", "atDepth") else "after_char",
        depth=depth if position == "atDepth" and depth is not None and depth >= 0 else None,
        role=role if role in ("system", "user", "assistant") else "system",
        insertion_order=_integer(raw.get("insertion_order")) or 0,
    )


def _worldbook(raw: object, char_name: str) -> tuple[Worldbook, ...]:
    if not isinstance(raw, dict):
        return ()
    entries = tuple(
        _entry(entry, index, char_name) for index, entry in enumerate(raw.get("entries", []))
        if isinstance(entry, dict) and entry.get("enabled") is not False and entry.get("content")
    )
    return (Worldbook(
        tier=1, scope=_text(raw.get("name")) or "character_card", entries=entries,
        scan_depth=_integer(raw.get("scan_depth")), token_budget=_integer(raw.get("token_budget")),
        recursive_scanning=raw.get("recursive_scanning") is True,
    ),)


def profile_from_card(card: CharacterCard, character_id: str) -> CharacterProfile:
    data = card.payload["data"]
    theme, _ = applicable_theme(card.phainon_extension)

    def text(key: str) -> str:
        return _text(data.get(key)).replace("{{char}}", card.name)

    sections = [f"角色名：{card.name}"]
    for key, label in (("system_prompt", "角色指令"), ("description", "角色设定"),
                       ("personality", "性格"), ("scenario", "情境"), ("mes_example", "对话示例")):
        if value := text(key):
            sections.append(f"{label}：\n{value}")

    return CharacterProfile(
        timeline_id=IMPORTED_TIMELINE, character_id=character_id, name=card.name,
        persona_prompt="\n\n".join(sections), assistant_prompt=load_ancient_machine_prompt(),
        default_theme="dawncloud_night" if theme and theme["base"] == "dark" else "okhema_daylight",
        worldbooks=_worldbook(data.get("character_book"), card.name),
        post_history_instructions=text("post_history_instructions"), theme=theme,
        first_mes=text("first_mes"), alternate_greetings=tuple(
            greeting.replace("{{char}}", card.name) for greeting in _strings(data.get("alternate_greetings"))
        ),
    )
