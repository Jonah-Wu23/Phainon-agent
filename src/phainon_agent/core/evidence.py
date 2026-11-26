import json
import os
import re
from collections import deque
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import quote, quote_plus

from phainon_agent.core.execution import NormalizedEngineEvent

_MAX_BYTES = 12_000
_MAX_SCAN = 256_000
_MAX_TAIL = 640
_MAX_DIFFS = 6
_MAX_TOOLS = 24
_MAX_PATHS = 24
_TERMINALS = frozenset({"turn.completed", "turn.failed", "turn.cancelled"})
_REDACTED = "[敏感证据已隐藏]"
_CONTROL = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]")
_SECRET_NAME = re.compile(
    r"(?:api[-_ ]?key|access[-_ ]?key|token|secret|password|passwd|passphrase|cookie|"
    r"credential|authorization|oauth|session(?:[-_ ]?id|$)|private[-_ ]?key|"
    r"connection[-_ ]?string|database[-_ ]?url)",
    re.I,
)
_SECRET_ASSIGNMENT = re.compile(
    r"\b[\w.-]{0,64}(?:api[-_ ]?key|access[-_ ]?key|token|secret|password|passwd|passphrase|"
    r"cookies?|credentials?|authorization|oauth|private[-_ ]?key|connection[-_ ]?string|database[-_ ]?url)"
    r"[\w.-]{0,32}[\\\"']{0,4}\s*[:=]|^\s*(?:set-cookie|authorization)\s*:|"
    r"--(?:password|api[-_]?key|token|secret|client[-_]?secret|cookie)\s+\S+", re.I | re.M,
)
_SECRET_MATERIAL = re.compile(
    r"-----BEGIN [A-Z0-9 ]*(?:KEY|CERTIFICATE|PGP MESSAGE)-----|"
    r"\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=\-]{4,}|"
    r"\b(?:sk[-_](?:proj-|ant-)?|xox[baprs]-|gh[pousr]_|github_pat_|hf_|AIza)[A-Za-z0-9_-]{10,}|"
    r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|"
    r"[a-z][a-z0-9+.\-]*://[^\s/]+@|\b(?:https?|ftp)://[^\s\"'<>]+\?",
    re.I,
)
_SENSITIVE_PATH = re.compile(
    r"(?:^|[/\\\s\"'`(])(?:\.env(?:\.[\w.-]+)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|"
    r"id_(?:rsa|dsa|ecdsa|ed25519)|credentials?(?:\.[\w.-]+)?|secrets?(?:\.[\w.-]+)?|"
    r"(?:[^/\\\s\"'`]+)\.(?:pem|key|pfx|p12))(?=$|[/\\\s\"'`:),])|"
    r"(?:^|[/\\])(?:\.dsh|\.ssh|\.aws|\.gnupg|AppData)(?:[/\\]|$)", re.I,
)
_ABSOLUTE_TEXT_PATH = re.compile(r"(?:[a-z]:[\\/]|file://|\\\\|(?<![\w/:/])/(?:home|Users|etc|var|root)/)", re.I)
_IDENTIFIER = re.compile(r"[A-Za-z][A-Za-z0-9_./:-]{0,79}\Z", re.ASCII)


def _env_secrets(env: Mapping[str, str]) -> frozenset[str]:
    values = set()
    for name, value in env.items():
        if not _SECRET_NAME.search(name):
            continue
        for line in value.splitlines():
            line = line.strip()
            if line:
                values.update((line, quote(line, safe=""), quote_plus(line), json.dumps(line)[1:-1]))
    return frozenset(values)


def _text_result(value: Any) -> str:
    if isinstance(value, str):
        return value
    if not isinstance(value, list):
        return ""
    parts = []
    length = 0
    for block in value:
        if isinstance(block, dict) and block.get("type") == "text":
            text = block.get("text")
            if isinstance(text, str):
                length += len(text)
                if length > _MAX_SCAN:
                    return _REDACTED
                parts.append(text)
    return "".join(parts)


@dataclass(slots=True)
class _Output:
    chunks: list[str] = field(default_factory=list)
    length: int = 0

    def append(self, text: str) -> None:
        if self.length <= _MAX_SCAN:
            self.length += len(text)
            if self.length > _MAX_SCAN:
                self.chunks.clear()
            elif text:
                self.chunks.append(text)

    def text(self) -> str:
        return _REDACTED if self.length > _MAX_SCAN else "".join(self.chunks)


@dataclass(slots=True)
class _Tool:
    name: str | None = None
    category: str | None = None
    private_input: bool = False
    output: dict[str, _Output] = field(default_factory=dict)


class ExecutionEvidence:
    def __init__(self, *, workspace: Path, env: Mapping[str, str] | None = None) -> None:
        self._workspace = Path(workspace).resolve()
        workspace_spellings = {str(self._workspace).rstrip("/\\"), self._workspace.as_posix().rstrip("/")}
        roots = "|".join(re.escape(root) for root in workspace_spellings if root)
        self._workspace_prefix = (re.compile(rf"(?<![\w:/\\])(?:{roots})(?=$|[/\\\s\"':,;)])[/\\]?",
                                             re.I if os.name == "nt" else 0) if roots else None)
        self._secrets = _env_secrets(os.environ if env is None else env)
        self._pending: dict[tuple[str, str], _Tool] = {}
        self._results: deque[dict[str, Any]] = deque(maxlen=_MAX_TOOLS)
        self._failed: deque[dict[str, Any]] = deque(maxlen=_MAX_TOOLS)
        self._changed: set[str] = set()
        self._terminal: dict[str, Any] = {"state": "incomplete"}
        self._count = 0

    def _private(self, text: str) -> bool:
        return bool(_SECRET_ASSIGNMENT.search(text) or _SECRET_MATERIAL.search(text)
                    or _SENSITIVE_PATH.search(text) or any(secret in text for secret in self._secrets))

    def _tail(self, text: str, *, private: bool = False) -> str:
        if not text:
            return ""
        if private or len(text) > _MAX_SCAN:
            return _REDACTED
        cleaned = _CONTROL.sub("", text).replace("\r\n", "\n")
        if self._workspace_prefix is not None:
            cleaned = self._workspace_prefix.sub(
                lambda match: "./" if match[0].endswith(("/", "\\")) else ".", cleaned,
            )
        if self._private(cleaned):
            # 整段隐藏可保护跨行对象和折叠凭证的边界。
            return _REDACTED
        safe = "\n".join(
            "[外部路径所在行已隐藏]" if _ABSOLUTE_TEXT_PATH.search(line) else line
            for line in cleaned.split("\n")
        ).strip()
        return f"…{safe[-_MAX_TAIL:]}" if len(safe) > _MAX_TAIL else safe

    def _path(self, value: Any) -> str | None:
        if not isinstance(value, str) or not value or len(value) > 320:
            return None
        if _CONTROL.search(value) or any(char in value for char in "\r\n\t"):
            return None
        try:
            path = self._workspace / value
            declared = path.relative_to(self._workspace).as_posix()
            if self._private(declared):
                return None
            relative = path.resolve().relative_to(self._workspace).as_posix()
        except (OSError, RuntimeError, ValueError):
            return None
        return relative if not self._private(relative) else None

    def _label(self, value: Any) -> str | None:
        if isinstance(value, str) and _IDENTIFIER.fullmatch(value) and not self._private(value):
            return value
        return None

    def observe(self, event: NormalizedEngineEvent) -> None:
        payload = event.payload
        kind = event.event_type
        if kind in _TERMINALS:
            self._terminal = {"state": kind, "error_code": self._label(payload.get("error_code"))}
            paths = payload.get("changed_files")
            if isinstance(paths, list):
                for value in paths:
                    self._add_path(value)
            if kind == "turn.failed" and (failure := self._failure(payload)):
                self._terminal["untrusted"] = {"failure": failure}
            elif kind == "turn.completed" and isinstance(summary := payload.get("summary"), str) and summary:
                self._terminal["untrusted"] = {"summary": self._tail(summary)}
            return
        if kind not in ("tool.started", "tool.output", "tool.completed"):
            return
        key = payload.get("engine_session_id"), payload.get("tool_call_id")
        if not all(isinstance(part, str) for part in key):
            return
        if kind == "tool.started":
            args = payload.get("args")
            private = isinstance(args, dict) and (
                any(isinstance(path := args.get(field), str) and self._path(path) is None
                    for field in ("file_path", "path", "workdir"))
                or (isinstance(command := args.get("command"), str) and self._private(command))
            )
            self._pending[key] = _Tool(self._label(payload.get("tool_name")),
                                       payload.get("category"), private)
        elif kind == "tool.output":
            tool = self._pending.get(key)
            stream, chunk = payload.get("stream"), payload.get("chunk")
            if tool is not None and stream in ("stdout", "stderr") and isinstance(chunk, str):
                tool.output.setdefault(stream, _Output()).append(chunk)
        else:
            self._record(self._pending.pop(key, _Tool()), payload)

    def _add_path(self, value: Any) -> str | None:
        path = self._path(value)
        if path is not None and len(self._changed) < _MAX_PATHS:
            self._changed.add(path)
        return path

    def _failure(self, payload: dict[str, Any], *, private: bool = False) -> str:
        raw = payload.get("raw_error")
        text = raw if isinstance(raw, str) else ""
        if isinstance(raw, dict):
            error = raw.get("error")
            fields = (raw, error) if isinstance(error, dict) else (raw,)
            text = "\n".join(value for obj in fields for key in ("reason", "message")
                             if isinstance(value := obj.get(key), str))
        return self._tail(text or _text_result(payload.get("result")), private=private)

    def _diff(self, payload: dict[str, Any], tool: _Tool) -> tuple[list[dict[str, Any]], int]:
        chunks = payload.get("diff_summary")
        if not isinstance(chunks, list):
            return [], 0
        projected: list[dict[str, Any]] = []
        for item in chunks[:_MAX_DIFFS]:
            if not isinstance(item, dict):
                continue
            raw_path = item.get("path")
            path = self._add_path(raw_path) if payload.get("ok") is True else self._path(raw_path)
            if path is None or tool.private_input:
                projected.append({"hidden": True})
                continue
            row: dict[str, Any] = {"path": path}
            for native, line in (("oldText", "before_tail"), ("newText", "after_tail")):
                value = item.get(native)
                if isinstance(value, str):
                    row[line] = self._tail(value)
                    row[f"{line}_truncated"] = len(value) > _MAX_TAIL
                elif value is None and native in item:
                    row[line] = None
            projected.append(row)
        return projected, max(0, len(chunks) - _MAX_DIFFS)

    def _record(self, tool: _Tool, payload: dict[str, Any]) -> None:
        ok = payload.get("ok")
        code = payload.get("exit_code")
        row: dict[str, Any] = {"tool": tool.name, "ok": ok if type(ok) is bool else None,
                               "exit_code": code if type(code) is int else None,
                               "error_code": self._label(payload.get("error_code"))}
        untrusted: dict[str, Any] = {}
        terminal = payload.get("terminal")
        native = terminal if isinstance(terminal, dict) else {}
        for stream in ("stdout", "stderr"):
            value = native.get(stream)
            if isinstance(value, str):
                untrusted[f"{stream}_tail"] = self._tail(value, private=tool.private_input)
            elif stream in tool.output:
                untrusted[f"{stream}_tail"] = self._tail(tool.output[stream].text(), private=tool.private_input)
        if tool.category == "shell" and ok is True and not untrusted:
            if text := _text_result(payload.get("result")):
                untrusted["terminal_tail"] = self._tail(text, private=tool.private_input)
        if ok is False:
            if failure := self._failure(payload, private=tool.private_input):
                untrusted["failure"] = failure
        if tool.category == "write" and ok is True:
            meta = payload.get("meta")
            if isinstance(meta, dict):
                self._add_path(meta.get("path"))
        changes, omitted = self._diff(payload, tool)
        if changes:
            untrusted["diff"] = changes
        if omitted:
            row["omitted_diffs"] = omitted
        if untrusted:
            row["untrusted"] = untrusted
        self._count += 1
        row["index"] = self._count
        if ok is False or (type(code) is int and code != 0):
            self._failed.append(row)
        else:
            self._results.append(row)

    def as_dict(self) -> dict[str, Any]:
        chosen: list[dict[str, Any]] = []
        paths: list[str] = []
        output = {"schema": "phainon.execution-evidence.v1", **self._terminal,
                  "changed_files": paths, "tools": chosen, "omitted_tools": self._count}
        for path in sorted(self._changed):
            paths.append(path)
            if len(json.dumps(paths, ensure_ascii=False).encode()) > 2400:
                paths.pop()
        for row in (*reversed(self._failed), *reversed(self._results)):
            if len(chosen) == _MAX_TOOLS:
                break
            chosen.append(row)
            if len(json.dumps(output, ensure_ascii=False).encode()) > _MAX_BYTES:
                chosen.pop()
                projected = {key: value for key, value in row.items() if key != "untrusted"}
                projected["details_omitted"] = True
                chosen.append(projected)
                if len(json.dumps(output, ensure_ascii=False).encode()) > _MAX_BYTES:
                    chosen.pop()
        chosen.sort(key=lambda row: row["index"])
        output["omitted_tools"] = self._count - len(chosen)
        return output
