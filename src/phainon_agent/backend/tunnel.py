from __future__ import annotations

import asyncio
import os
import re
import shutil
from collections import deque
from collections.abc import Callable
from typing import Literal, TypedDict


class TunnelState(TypedDict):
    state: Literal["off", "starting", "ready", "failed"]
    url: str | None
    error: str | None


class QuickTunnel:
    def __init__(self, changed: Callable[[], None]) -> None:
        self.state: TunnelState = {"state": "off", "url": None, "error": None}
        self._changed = changed
        self._lock = asyncio.Lock()
        self._task: asyncio.Task[None] | None = None

    def _set(
        self, state: Literal["off", "starting", "ready", "failed"],
        url: str | None = None, error: str | None = None,
    ) -> None:
        self.state.update(state=state, url=url, error=error)
        self._changed()

    async def start(self, port: int) -> None:
        if not 1 <= port <= 65535:
            raise ValueError("远程 loopback 监听端口必须在 1–65535 之间")
        async with self._lock:
            await self._stop()
            self._set("starting")
            self._task = asyncio.create_task(self._run(port), name="cloudflared")

    async def stop(self) -> None:
        async with self._lock:
            await self._stop()
            self._set("off")

    async def _stop(self) -> None:
        if self._task is not None:
            if not self._task.done():
                self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _run(self, port: int) -> None:
        process: asyncio.subprocess.Process | None = None
        diagnostics: deque[str] = deque(maxlen=8)
        failure: str | None = None
        try:
            binary = shutil.which(os.environ.get("PHAINON_CLOUDFLARED_EXE") or "cloudflared")
            if binary is None:
                raise FileNotFoundError(
                    "找不到 cloudflared。Windows 可运行 winget install --id Cloudflare.cloudflared "
                    "--exact；其他系统按 https://developers.cloudflare.com/cloudflare-one/"
                    "connections/connect-networks/downloads/ 安装官方程序。将其加入 PATH，"
                    "或设置 PHAINON_CLOUDFLARED_EXE 为可执行文件路径。"
                )
            # 不使用 BREAKAWAY，子进程继续受原生宿主的 KillOnClose Job Object 管理。
            spawn = asyncio.create_task(asyncio.create_subprocess_exec(
                binary, "tunnel", "--no-autoupdate",
                "--loglevel", "info", "--url", f"http://127.0.0.1:{port}",
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            ))
            try:
                process = await asyncio.shield(spawn)
            except asyncio.CancelledError:
                # 创建进程期间取消时仍取得句柄，交由 finally 终止并回收。
                process = await spawn
                raise
            assert process.stdout is not None
            announced = False
            connected = False
            url: str | None = None
            deadline = asyncio.get_running_loop().time() + 95
            while True:
                if self.state["state"] == "ready":
                    line = await process.stdout.readline()
                else:
                    remaining = max(0, deadline - asyncio.get_running_loop().time())
                    line = await asyncio.wait_for(process.stdout.readline(), remaining)
                if not line:
                    code = await process.wait()
                    failure = f"cloudflared 已退出，退出码 {code}"
                    break
                text = line.decode("utf-8", errors="replace").strip()
                if text and not re.search(r"\b(?:DBG|INF)\b", text):
                    diagnostics.append(text)
                if "Your quick Tunnel has been created!" in text:
                    announced = True
                if announced:
                    match = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com(?=[\s|]|$)", text)
                    if match and not match.group().endswith("//api.trycloudflare.com"):
                        url = match.group()
                if "Registered tunnel connection" in text:
                    connected = True
                if url and connected and self.state["state"] != "ready":
                    self._set("ready", url=url)
        except TimeoutError:
            failure = "cloudflared 在 95 秒内未同时公告 Quick Tunnel 地址并注册连接"
        except (OSError, ValueError) as exc:
            failure = f"{type(exc).__name__}: {exc}"
        finally:
            if process is not None and process.returncode is None:
                try:
                    process.terminate()
                except ProcessLookupError:
                    pass
                try:
                    await asyncio.wait_for(process.communicate(), 5)
                except TimeoutError:
                    process.kill()
                    await process.communicate()
            if failure is not None:
                if process is not None and "退出码" not in failure:
                    failure += f"（退出码 {process.returncode}）"
                if diagnostics:
                    failure += "\n" + "\n".join(diagnostics)
                self._set("failed", error=failure)
