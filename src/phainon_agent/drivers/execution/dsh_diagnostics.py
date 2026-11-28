import asyncio
import json
import os
import re
from collections import deque
from collections.abc import Callable, Mapping
from functools import cache
from importlib.resources import files

_DIAGNOSTIC_PREFIX = b"PHAINON_DSH_DIAGNOSTIC "
_DIAGNOSTIC_CODES = {
    "version-check": {"package-missing", "version-mismatch"},
    "profile-init": {"profile-unavailable"},
    "runtime-boot": {"boot-failed"},
    "model-catalog": {"catalog-failed"},
}
_PUBLIC_VERSION = re.compile(r"\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:alpha|beta|rc)\.\d{1,5})?", re.ASCII)
_ANSI_STYLE = re.compile(rb"\x1b\[[\d;]*m")
_NODE_IMPORT = re.compile(
    rb"^(Error(?: \[(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND)\])?: Cannot find (?:module|package) )"
    rb"'([^'\r\n]+)'(?=$| imported from )"
)
_NODE_REASON = re.compile(
    rb"^(Error: (?:connect (?:ECONNREFUSED|ECONNRESET|ETIMEDOUT)|"
    rb"EACCES: permission denied|EPERM: operation not permitted|ENOENT: no such file or directory|"
    rb"ENOTDIR: not a directory|EEXIST: file already exists))(?=$|[, :])"
)
_STDERR_LABELS = re.compile(
    rb"\b(?:WARN|ERROR|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_PACKAGE_PATH_NOT_EXPORTED|"
    rb"EACCES|EPERM|ENOENT|ENOTDIR|EEXIST|EADDRINUSE|ECONNREFUSED|ECONNRESET|ETIMEDOUT|"
    rb"SyntaxError|TypeError|ReferenceError)\b"
)
_AUTH_CONTEXT = re.compile(
    rb"(?<![a-z0-9])(?:authorization|bearer|cookies?|oauth|tokens?|credentials?|"
    rb"passw(?:or)?d|secrets?|api[-_ ]?key|private[-_ ]?key)(?![a-z0-9])", re.I,
)
_CONFIG_CONTEXT = re.compile(rb"(?:\bconfig(?:uration)?\b|\.env\b|\bprofile\b)", re.I)
_PATH_CONTEXT = re.compile(rb"(?:[A-Za-z]:[\\/]|file://|\\\\|^(?:at |Require stack:|[- ]+/))")
_SECRET_ENV_NAME = re.compile(r"TOKEN|SECRET|AUTH|KEY|CREDENTIAL|PASSWORD|PASSWD|COOKIE|SESSION", re.I)
_PEM_START = re.compile(rb"^-----BEGIN (?:[A-Z0-9]+ )*(?:PRIVATE KEY|CERTIFICATE)-----$")
_PEM_END = re.compile(rb"^-----END (?:[A-Z0-9]+ )*(?:PRIVATE KEY|CERTIFICATE)-----$")


@cache
def _public_packages() -> frozenset[str]:
    manifest = json.loads(files("runtimes.dsh").joinpath("manifest.json").read_text("utf-8"))
    return frozenset((*manifest["packages"], *manifest.get("minimumPackages", {}),
                      "@deepseek-ai/dsh-app-boot"))


def _structured_diagnostic(line: bytes, public: Callable[[str], bool]) -> str | None:
    try:
        entry = json.loads(line[len(_DIAGNOSTIC_PREFIX):])
    except (ValueError, UnicodeError):
        return None
    if not isinstance(entry, dict):
        return None
    phase, code = entry.get("phase"), entry.get("code")
    if not isinstance(phase, str) or not isinstance(code, str):
        return None
    if code not in _DIAGNOSTIC_CODES.get(phase, ()):
        return None
    safe = [f"phase={phase}", f"code={code}"]
    if entry.get('ioError') in ('EACCES', 'EPERM') and entry.get('operation') == 'open':
        safe.extend((f"ioError={entry['ioError']}", 'operation=open'))
        if phase == 'runtime-boot' and os.name == 'nt':
            safe.append('Windows 拒绝打开 DSH 运行文件。请从正常的本地安装目录启动桌面应用，并确认当前账户有权写入 DSH 运行状态。')
    package = entry.get("package")
    if isinstance(package, str) and package in _public_packages() and public(package):
        safe.append(f"package={package}")
        for key in ("expected", "actual"):
            version = entry.get(key)
            if isinstance(version, str) and _PUBLIC_VERSION.fullmatch(version) and public(version):
                safe.append(f"{key}={version}")
    return " ".join(safe)


class _StderrRing:
    def __init__(self, env: Mapping[str, str]) -> None:
        self._structured: deque[str] = deque(maxlen=8)
        self._ordinary: deque[str] = deque(maxlen=24)
        self._inside_pem = False
        self._env_fragments = frozenset(
            fragment.strip()
            for name, value in env.items()
            if _SECRET_ENV_NAME.search(name)
            for fragment in value.splitlines()
            if fragment.strip()
        )

    def snapshot(self) -> tuple[str, ...]:
        return (*self._structured, *self._ordinary)

    def _public(self, value: str) -> bool:
        return not any(fragment in value or value in fragment for fragment in self._env_fragments)

    def _project(self, line: bytes, complete: bool) -> str:
        if complete and (match := _NODE_IMPORT.match(line)):
            target = match[2].decode("ascii", errors="replace")
            if target.removesuffix("/package.json") not in _public_packages() or not self._public(target):
                target = "[模块标识已保护]"
            detail = f"{match[1].decode('ascii')}'{target}'"
            return f"{detail} [导入位置已保护]" if match.end() < len(line) else detail
        if complete and line == b"SyntaxError: Unexpected end of JSON input":
            return "SyntaxError: Unexpected end of JSON input"
        if match := _NODE_REASON.match(line):
            detail = match[1].decode("ascii")
            if not complete or match.end() < len(line):
                return f"{detail} [上下文已保护]"
            return detail
        if _AUTH_CONTEXT.search(line):
            return "stderr: 身份验证上下文已保护"
        if _CONFIG_CONTEXT.search(line):
            return "stderr: 配置上下文已保护"
        if _PATH_CONTEXT.search(line):
            return "stderr: 路径或调用位置已保护"
        labels = sorted({label.decode("ascii") for label in _STDERR_LABELS.findall(line)})
        if labels:
            return f"stderr: {', '.join(labels)}"
        return "stderr: 详细内容已保护"

    def _record(self, prefix: bytes, size: int) -> None:
        line = _ANSI_STYLE.sub(b"", prefix).strip()
        complete = size == len(prefix)
        if complete and _PEM_START.fullmatch(line):
            self._inside_pem = True
            self._append("[REDACTED PEM BLOCK]")
            return
        if self._inside_pem:
            if complete and _PEM_END.fullmatch(line):
                self._inside_pem = False
            return
        if complete and line.startswith(_DIAGNOSTIC_PREFIX):
            if diagnostic := _structured_diagnostic(line, self._public):
                self._structured.append(diagnostic)
                return
        if line:
            # stderr 只持久保留公开错误格式；其他内容转为诊断类别。
            self._append(self._project(line, complete))

    def _append(self, detail: str) -> None:
        if not self._ordinary or self._ordinary[-1] != detail:
            self._ordinary.append(detail)

    async def drain(self, stream: asyncio.StreamReader) -> None:
        prefix = b""
        size = 0
        while chunk := await stream.read(4096):
            *lines, remainder = chunk.split(b"\n")
            for line in lines:
                self._record(prefix + line[: 512 - len(prefix)], size + len(line))
                prefix, size = b"", 0
            prefix += remainder[: 512 - len(prefix)]
            size += len(remainder)
        if size:
            self._record(prefix, size)
