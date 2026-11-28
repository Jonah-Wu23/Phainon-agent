from functools import lru_cache

import regex

from .phainon_loader import WorldbookEntry

_REGEX_FLAGS = {"i": regex.IGNORECASE, "m": regex.MULTILINE, "s": regex.DOTALL}
_JS_FLAGS = frozenset("gimsuy")
_MATCH_TIMEOUT = 0.05


@lru_cache(maxsize=512)
def _compile(pattern: str, flags: int) -> regex.Pattern:
    return regex.compile(pattern, flags)


def _search(key: str, pattern: str, flags: int, text: str, *, sticky: bool = False) -> bool:
    try:
        compiled = _compile(pattern, flags)
        match = compiled.match if sticky else compiled.search
        return match(text, timeout=_MATCH_TIMEOUT) is not None
    except (regex.error, TimeoutError) as error:
        raise ValueError(f"世界书触发词 {key!r} 匹配失败：{error}") from error


def _matches(key: str, text: str, entry: WorldbookEntry) -> bool:
    if not key:
        return False
    pattern, slash, suffix = key[1:].rpartition("/") if key.startswith("/") else ("", "", "")
    if slash and pattern and set(suffix) <= _JS_FLAGS:
        flags = 0
        for flag in suffix:
            flags |= _REGEX_FLAGS.get(flag, 0)
        return _search(key, pattern, flags, text, sticky="y" in suffix)
    if entry.use_regex:
        flags = 0 if entry.case_sensitive else regex.IGNORECASE
        return _search(key, key, flags, text)
    if not entry.case_sensitive:
        key, text = key.casefold(), text.casefold()
    if entry.match_whole_words:
        return _search(key, rf"(?<!\w){regex.escape(key)}(?!\w)", 0, text)
    return key in text


def entry_matches(entry: WorldbookEntry, text: str) -> bool:
    if entry.constant:
        return True
    if not text or not any(_matches(key, text, entry) for key in entry.keys):
        return False
    if not (entry.selective and entry.secondary_keys):
        return True
    hits = [_matches(key, text, entry) for key in entry.secondary_keys]
    logic = entry.selective_logic if entry.selective_logic in (0, 1, 2, 3) else 0
    return (any(hits), not all(hits), not any(hits), all(hits))[logic]
