import json
import os
import re
from collections import deque
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import quote, quote_plus

from phainon_agent.core.execution import NormalizedEngineEvent

_MAX_SCAN = 256_000
_MAX_PATH_TEXT = 320
_RESULT_LIMIT = 140
_TERMINALS = frozenset({"turn.completed", "turn.failed", "turn.cancelled"})
_REDACTED = "[敏感证据已隐藏]"
_CONTROL = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]")
_SECRET_NAME = re.compile(
    r"(?:^|[-_ ])(?:api[-_ ]?key|access[-_ ]?key(?:[-_ ]?id)?|token|secret(?:[-_ ]?key)?|"
    r"password|passwd|passphrase|cookie|credentials?|authorization|oauth|session(?:[-_ ]?id)?|"
    r"private[-_ ]?key|connection[-_ ]?string|database[-_ ]?url)\Z", re.I,
)
_PRIVATE_KEY = re.compile(
    r"-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?)-----.*?(?:-----END \1-----|\Z)", re.S,
)
_KEY_PREFIX = re.compile(
    r"\b(?:sk[-_]|xox[baprs]-|gh[pousr]_|github_pat_|glpat-|hf_|AIza)[A-Za-z0-9_-]{10,}|"
    r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+",
)
_SENSITIVE_PATH = re.compile(
    r"(?:^|[/\\\s\"'`(])(?:\.env(?:\.[\w.-]+)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|"
    r"id_(?:rsa|dsa|ecdsa|ed25519)|credentials?(?:\.[\w.-]+)?|secrets?(?:\.[\w.-]+)?|"
    r"(?:[^/\\\s\"'`]+)\.(?:pem|key|pfx|p12))(?=$|[/\\\s\"'`:),])|"
    r"(?:^|[/\\])(?:\.dsh|\.ssh|\.aws|\.gnupg)(?:[/\\]|$)", re.I,
)


def _env_secrets(env: Mapping[str, str]) -> list[str]:
    values = set()
    for name, value in env.items():
        if not _SECRET_NAME.search(name):
            continue
        for line in value.splitlines():
            line = line.strip()
            if line:
                values.update((line, quote(line, safe=""), quote_plus(line), json.dumps(line)[1:-1]))
    return sorted(values, key=len, reverse=True)


def _excerpt(text: str, limit: int, *, tail: bool = False) -> str:
    if len(text) <= limit:
        return text
    if tail:
        return f"…{text[-(limit - 1):]}"
    return f"{text[:limit - 1]}…"


def _text_result(value: Any) -> str:
    if isinstance(value, str):
        return value
    if not isinstance(value, list):
        return ""
    output = _Output()
    for block in value:
        if isinstance(block, dict) and block.get("type") == "text":
            if isinstance(text := block.get("text"), str):
                output.append(text)
    return output.text()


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
        return "".join(self.chunks)


@dataclass(slots=True)
class _Tool:
    name: str | None = None
    category: str | None = None
    private_input: bool = False
    path: str | None = None
    write_excerpt: str = ""
    stdout: _Output = field(default_factory=_Output)


class ExecutionEvidence:
    def __init__(self, *, workspace: Path, env: Mapping[str, str] | None = None) -> None:
        self._workspace = Path(workspace).resolve()
        spellings = {str(self._workspace).rstrip("/\\"), self._workspace.as_posix().rstrip("/\\")}
        roots = "|".join(re.escape(root) for root in spellings if root)
        self._workspace_prefix = re.compile(
            rf"(?<![\w:/\\])(?:{roots})(?=$|[/\\\s\"':,;)])[/\\]?", re.I if os.name == "nt" else 0,
        ) if roots else None
        self._secrets = _env_secrets(os.environ if env is None else env)
        self._pending: dict[tuple[str, str], _Tool] = {}
        self._results: deque[tuple[str | None, str]] = deque(maxlen=2)
        self._failures: deque[tuple[str | None, str | None, str]] = deque(maxlen=2)
        self._last_approval: str | None = None
        self._changed: set[str] = set()
        self._state = "incomplete"

    def _redact(self, text: str) -> str:
        text = _PRIVATE_KEY.sub(_REDACTED, text)
        for secret in self._secrets:
            text = text.replace(secret, _REDACTED)
        return _KEY_PREFIX.sub(_REDACTED, text)

    def _clean(self, text: str) -> str:
        text = _CONTROL.sub("", text.replace("\r\n", "\n"))
        text = self._redact(text)
        if self._workspace_prefix is not None:
            text = self._workspace_prefix.sub(
                lambda match: "./" if match[0].endswith(("/", "\\")) else ".", text,
            )
        return text

    def _text(self, text: Any, limit: int, *, tail: bool = False) -> str:
        if not isinstance(text, str) or len(text) > _MAX_SCAN:
            return ""
        return _excerpt(self._clean(text).strip(), limit, tail=tail)

    def _path(self, value: Any) -> str | None:
        if not isinstance(value, str) or not value or _CONTROL.search(value) or "\n" in value:
            return None
        try:
            path = self._workspace / value
            declared = path.relative_to(self._workspace).as_posix()
            relative = path.resolve().relative_to(self._workspace).as_posix()
        except (OSError, RuntimeError, ValueError):
            return None
        if len(relative) <= _MAX_PATH_TEXT and all(
            not _SENSITIVE_PATH.search(name) and self._redact(name) == name
            for name in (declared, relative)
        ):
            return relative
        return None

    def observe(self, event: NormalizedEngineEvent) -> None:
        payload = event.payload
        kind = event.event_type
        if kind == "approval.resolved":
            self._last_approval = {
                "allowed-once": "放行一次", "rejected": "拒绝", "cancelled": "取消",
            }.get(payload.get("outcome"))
            return
        if kind in _TERMINALS:
            self._finish(kind, payload)
            return
        if kind not in ("tool.started", "tool.output", "tool.completed"):
            return
        session, call = payload.get("engine_session_id"), payload.get("tool_call_id")
        if not isinstance(session, str) or not isinstance(call, str):
            return
        key = session, call
        if kind == "tool.started":
            args = payload.get("args")
            args = args if isinstance(args, dict) else {}
            path = self._path(args.get("file_path") or args.get("path") or args.get("workdir"))
            self._pending[key] = _Tool(
                name=payload.get("tool_name"), category=payload.get("category"),
                private_input=any(
                    isinstance(value := args.get(arg), str) and _SENSITIVE_PATH.search(value)
                    for arg in ("file_path", "path", "workdir", "command")
                ),
                path=path,
                write_excerpt=self._text(args.get("content"), _RESULT_LIMIT)
                if path and payload.get("tool_name") == "write" else "",
            )
        elif kind == "tool.output":
            tool = self._pending.get(key)
            stream, chunk = payload.get("stream"), payload.get("chunk")
            if tool and not tool.private_input and stream == "stdout" and isinstance(chunk, str):
                tool.stdout.append(chunk)
        else:
            self._record(self._pending.pop(key, _Tool()), payload)

    def _finish(self, kind: str, payload: dict[str, Any]) -> None:
        self._state = kind
        if isinstance(paths := payload.get("changed_files"), list):
            for path in paths:
                self._add_path(path)

    def _add_path(self, value: Any) -> None:
        if len(self._changed) < 24 and (path := self._path(value)) is not None:
            self._changed.add(path)

    def _numbered(self, path: str, rows: Any, number_key: str, text_key: str) -> str:
        if not isinstance(rows, list):
            return ""
        lines = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            number, raw = row.get(number_key), row.get(text_key)
            if (type(number) is not int or not 1 <= number <= 2**53 - 1
                    or not isinstance(raw, str) or len(raw) > _MAX_SCAN):
                continue
            if _PRIVATE_KEY.search(raw):
                return ""
            text = self._clean(raw).rstrip()
            if text and text.strip() != _REDACTED:
                lines.append(_excerpt(f"{path}:{number}: {text}", _RESULT_LIMIT))
                if sum(map(len, lines)) + len(lines) - 1 >= _RESULT_LIMIT:
                    break
        return _excerpt("\n".join(lines), _RESULT_LIMIT)

    def _source(self, tool: _Tool, meta: dict[str, Any], result: Any) -> str:
        if tool.name == "read":
            if isinstance(rows := meta.get("lines"), list):
                path = self._path(meta.get("path"))
                if path and (tool.path is None or path == tool.path):
                    return self._numbered(path, rows, "number", "text")
            elif tool.path and (raw := _text_result(result)):
                header = raw.partition("\n")[0].rstrip("\r")
                if header.startswith("<path>"):
                    path = self._path(header.removeprefix("<path>").removesuffix("</path>"))
                    if not header.endswith("</path>") or path != tool.path:
                        return ""
                    _, wrapper, content = raw.replace("\r\n", "\n").partition("\n<content>\n")
                    if wrapper:
                        raw = content.rstrip("\n").removesuffix("\n</content>")
                if (text := self._text(raw, 95, tail=True)) and text != _REDACTED:
                    return _excerpt(f"{tool.path}：{text}", _RESULT_LIMIT)
        elif tool.name == "grep" and meta.get("shape") == "matches":
            if isinstance(files := meta.get("files"), list):
                for file in files:
                    if isinstance(file, dict) and (path := self._path(file.get("path"))):
                        if text := self._numbered(path, file.get("matches"), "lineNumber", "line"):
                            return text
        elif tool.name == "glob" and meta.get("shape") == "paths":
            if isinstance(paths := meta.get("paths"), list):
                selected = _select_paths(map(self._path, paths), _RESULT_LIMIT, count=3)
                return ", ".join(selected)
        return ""

    def _record(self, tool: _Tool, payload: dict[str, Any]) -> None:
        ok = payload.get("ok")
        code = payload.get("exit_code")
        nonzero = type(code) is int and code != 0
        raw_meta = payload.get("meta")
        meta = raw_meta if isinstance(raw_meta, dict) else {}
        path = tool.path or self._path(meta.get("path"))
        if ok is False or nonzero:
            operation = {"read": "读取", "write": "写入", "search": "查找", "shell": "运行命令"}.get(
                tool.category, "操作",
            )
            cause = {
                "FS_NOT_FOUND": "未找到", "FS_SANDBOX_DENIED": "权限受限",
                "APPROVAL_REJECTED": "审批未通过", "SANDBOX_DENIED": "权限受限",
                "SANDBOX_PREPARATION_FAILED": "权限准备失败",
                "AUTO_REVIEW_DENIED": "自动审查未通过", "AUTO_REVIEW_FAILED": "自动审查失败",
            }.get(payload.get("error_code"), "失败")
            if nonzero:
                cause = f"退出码 {code}"
            self._failures.append((tool.category, path, f"{operation}：{cause}"))
            return
        if ok is not True or tool.private_input:
            return
        if path and tool.category in ("read", "write"):
            for failure in tuple(self._failures):
                if failure[:2] == (tool.category, path):
                    self._failures.remove(failure)
        if tool.category == "write":
            written_path = self._path(meta.get("path"))
            self._add_path(meta.get("path"))
            if path:
                self._forget_result(path)
            # 新建文件时 DSH 可以只确认路径，不回传差异。仅在成功且路径一致时引用此次写入。
            if (written_path and written_path == tool.path and not payload.get("diff_summary")
                    and tool.write_excerpt and tool.write_excerpt != _REDACTED):
                self._record_result(written_path, f"{written_path} 写入内容节选：\n{tool.write_excerpt}")
            if isinstance(diffs := payload.get("diff_summary"), list):
                for item in diffs:
                    if isinstance(item, dict) and (changed := self._path(item.get("path"))):
                        self._add_path(changed)
                        self._forget_result(changed)
                        text = self._text(item.get("newText"), _RESULT_LIMIT)
                        if text and text != _REDACTED:
                            self._record_result(changed, f"{changed} 写入内容节选：\n{text}")
        elif tool.category in ("read", "search"):
            self._record_result(path, self._source(tool, meta, payload.get("result")))
        elif tool.category == "shell":
            terminal = payload.get("terminal")
            stdout = terminal.get("stdout") if isinstance(terminal, dict) else None
            if not isinstance(stdout, str):
                stdout = tool.stdout.text()
                if not stdout and type(code) is int:
                    raw = _text_result(payload.get("result")).replace("\r\n", "\n").rstrip()
                    raw = ("\n" + raw).removesuffix(f"\n[exit code: {code}]")
                    stdout = raw.partition("\n[stderr]\n")[0]
            self._record_result(None, self._text(stdout, _RESULT_LIMIT, tail=True))
        elif tool.category == "web":
            self._record_result(None, self._text(_text_result(payload.get("result")), _RESULT_LIMIT, tail=True))

    def _record_result(self, path: str | None, text: str) -> None:
        if text and text != _REDACTED:
            item = path, text
            if item in self._results:
                self._results.remove(item)
            self._results.append(item)

    def _forget_result(self, path: str) -> None:
        for result in tuple(self._results):
            if result[0] == path:
                self._results.remove(result)

    def work_result(self, assistant: str = '古代机械') -> str:
        if self._state == 'turn.cancelled' or self._last_approval == '取消':
            return '交办的事情取消了。'
        if self._last_approval == '拒绝':
            return '搭档没有放行那次操作。'
        if self._failures:
            if self._failures[-1][2] in ('读取：未找到', '查找：未找到'):
                return '那次查找没找到目标。'
            return '那次工作还有一步没办成。'
        if self._state == 'turn.failed':
            return '那次工作没能办完。'
        if self._changed:
            return (f'搭档放行后，{assistant}已经改好了。' if self._last_approval == '放行一次'
                    else f'{assistant}已经改好了。')
        return f'{assistant}已经结束了那次工作。'

    def dialogue_facts(self) -> str:
        state = {
            "turn.completed": "已结束", "turn.failed": "执行失败", "turn.cancelled": "已取消",
        }.get(self._state, "未完成")
        lines = [f"执行回合：{state}"]
        if self._last_approval:
            lines.append(f"审批：{self._last_approval}")
        if paths := _select_paths(sorted(self._changed), _MAX_PATH_TEXT, count=6):
            lines.append(f"变更文件：{', '.join(paths)}")
        for _, path, failure in self._failures:
            lines.append(f"{path} {failure}" if path else failure)
        if self._results:
            lines.extend(("工具实得内容（从早到晚）：", *(text for _, text in self._results)))
        return "\n".join(lines)

def _select_paths(paths: Iterable[str | None], limit: int, *, count: int) -> list[str]:
    selected = []
    for path in paths:
        if path and len(path) <= limit:
            selected.append(path)
            limit -= len(path) + 2
            if len(selected) == count:
                break
    return selected
