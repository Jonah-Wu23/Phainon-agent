import asyncio
import json
import os
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from typing import Any

from dotenv import dotenv_values

from phainon_agent.core.dialogue import DialogueMessage, SystemTail
from phainon_agent.core.execution import ModelSelection
from phainon_agent.drivers.dialogue.deepseek_messages import project_deepseek_messages
from phainon_agent.drivers.execution.dsh_diagnostics import _StderrRing, primary_diagnostic
from phainon_agent.drivers.execution.dsh_rpc import _spawn
from runtimes.dsh import desktop_sdk_launch


def dialogue_settings() -> dict[str, str]:
    configured_path = os.environ.get('PHAINON_DIALOGUE_ENV_FILE')
    path = Path(configured_path).resolve(strict=True) if configured_path else Path('.env')
    loaded = dotenv_values(path, interpolate=False, encoding='utf-8-sig') if path.is_file() else {}
    names = ('BACKEND', 'DSH_PROVIDER', 'DSH_MODEL', 'DSH_REASONING_EFFORT')
    return {name: os.environ.get(f'PHAINON_DIALOGUE_{name}', loaded.get(f'PHAINON_DIALOGUE_{name}') or '')
            for name in names}


def subscription_messages(
    provider: str, messages: Sequence[DialogueMessage],
) -> list[dict[str, str]]:
    if provider == 'deepseek-account':
        messages = project_deepseek_messages(messages)
    # 标准 API 保留中插 system；Codex 的 llm.stream 会过滤它们，须折叠到末帧 PHI 之前。
    if provider == 'codex-chatgpt' and len(messages) > 2 and messages[-1][0] == 'system':
        middle = messages[1:-1]
        entries = [text for role, text in middle if role == 'system']
        if entries:
            tail = messages[-1][1]
            if not isinstance(tail, SystemTail):
                raise ValueError('折叠世界书需要现场指令与角色后置指令的分界。')
            folded = '\n\n'.join((tail.instruction, *entries, tail.phi))
            messages = [messages[0], *(frame for frame in middle if frame[0] != 'system'), ('system', folded)]
    return [{'role': role, 'content': text} for role, text in messages]


def _frame_error(frame: dict[str, Any]) -> RuntimeError:
    code = frame.get('code') or frame.get('reason')
    if code == 'PROVIDER_UNREGISTERED':
        return RuntimeError(frame.get('message') or '所选订阅线路未在桌面 DSH 注册')
    status = frame.get('status')
    detail = f'{code}（HTTP {status}）' if status is not None else code
    return RuntimeError(f'DSH 订阅对话失败：{detail}')


class DshBridgeDialogueModel:
    def __init__(self, selection: ModelSelection | None = None, *, launch=desktop_sdk_launch) -> None:
        self._launch = launch
        self._selection = selection
        self._process: asyncio.subprocess.Process | None = None
        self._stderr: asyncio.Task[None] | None = None
        self._ring: _StderrRing | None = None
        self._wire_lock = asyncio.Lock()
        self._closed = False

    @classmethod
    def from_env(cls) -> 'DshBridgeDialogueModel':
        return cls()

    async def _drain_stderr(self, stream: asyncio.StreamReader) -> None:
        # 只保留经过脱敏的结构化启动诊断，不读取或导出任何账号内容。
        if self._ring is not None:
            await self._ring.drain(stream)

    async def _frame(self, process: asyncio.subprocess.Process) -> dict[str, Any]:
        assert process.stdout is not None
        if line := await asyncio.wait_for(process.stdout.readline(), timeout=120):
            value = json.loads(line)
            if isinstance(value, dict):
                return value
            raise ValueError('DSH 对话桥返回了无效的事件对象')
        await process.wait()
        if self._stderr is not None:
            await self._stderr
        diagnostics = self._ring.snapshot() if self._ring is not None else ()
        structured = primary_diagnostic(diagnostics)
        detail = structured or (diagnostics[0] if diagnostics else '没有可公开的启动诊断')
        raise RuntimeError(f'DSH 对话桥退出：{process.returncode}，诊断：{detail}')

    async def _connect(self) -> asyncio.subprocess.Process:
        if self._process is not None:
            return self._process
        argv, env = self._launch(dialogue=True)
        self._ring = _StderrRing(env)
        process = self._process = await _spawn(argv, env)
        assert process.stderr is not None
        self._stderr = asyncio.create_task(self._drain_stderr(process.stderr))
        if await self._frame(process) != {'type': 'ready'}:
            raise RuntimeError('DSH 对话桥未确认就绪')
        return process

    async def _stop(self) -> None:
        process, self._process = self._process, None
        stderr, self._stderr = self._stderr, None
        if process is not None:
            assert process.stdin is not None
            process.stdin.close()
            try:
                await asyncio.wait_for(process.wait(), timeout=3)
            except TimeoutError:
                if process.returncode is None:
                    process.kill()
                await process.wait()
        if stderr is not None:
            await stderr

    async def stream_reply(
        self, messages: Sequence[DialogueMessage], *, structured: bool = False,
    ) -> AsyncIterator[str]:
        # 订阅线路由消息内容指定输出格式，桥接协议没有 response_format。
        async with self._wire_lock:
            if self._closed:
                raise RuntimeError('DSH 对话桥已关闭')
            if self._selection is None:
                config = dialogue_settings()
                if not config['DSH_PROVIDER'] or not config['DSH_MODEL']:
                    raise ValueError('订阅对话需要配置 PHAINON_DIALOGUE_DSH_PROVIDER 和 PHAINON_DIALOGUE_DSH_MODEL')
                self._selection = ModelSelection(config['DSH_PROVIDER'], config['DSH_MODEL'],
                                                 config['DSH_REASONING_EFFORT'] or None)
            route = self._selection
            received_terminal = False
            try:
                process = await self._connect()
                assert process.stdin is not None
                payload = {
                    'provider': route.provider, 'model': route.model,
                    'messages': subscription_messages(route.provider, messages),
                }
                if route.reasoning_effort is not None:
                    payload['reasoningEffort'] = route.reasoning_effort
                process.stdin.write(json.dumps(payload, ensure_ascii=False).encode('utf-8') + b'\n')
                await process.stdin.drain()
                while True:
                    frame = await self._frame(process)
                    if frame['type'] == 'delta':
                        yield frame['text']
                        continue
                    if frame['type'] not in ('finish', 'error'):
                        raise ValueError('DSH 对话桥返回了未知事件类型')
                    received_terminal = True
                    if frame['type'] == 'error' or frame.get('reason') != 'stop':
                        raise _frame_error(frame)
                    return
            finally:
                if not received_terminal:
                    await self._stop()

    async def aclose(self) -> None:
        async with self._wire_lock:
            self._closed = True
            await self._stop()
