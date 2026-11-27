import asyncio
import json
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from phainon_agent.core.execution import ApprovalOutcome, ProviderModelInfo

from .dsh_diagnostics import _StderrRing

JsonObject = dict[str, Any]
RpcId = int | str
_FRAME_LIMIT = 32 * 1024 * 1024


class DshSdkError(RuntimeError):
    code = "DSH_SDK_ERROR"

    def details(self) -> JsonObject:
        return {"message": str(self)}


class DshProtocolError(DshSdkError):
    code = "DSH_PROTOCOL_ERROR"


class DshRpcError(DshSdkError):
    code = "DSH_RPC_ERROR"

    def __init__(self, method: str, rpc_error: JsonObject) -> None:
        self.method = method
        self.rpc_error = rpc_error
        super().__init__(f"{method}: {rpc_error['message']}")

    def details(self) -> JsonObject:
        return {"method": self.method, **self.rpc_error}


class DshProcessError(DshSdkError):
    code = "DSH_PROCESS_ERROR"

    def __init__(self, message: str, returncode: int | None, stderr: tuple[str, ...]) -> None:
        super().__init__(message)
        self.returncode = returncode
        self.stderr = stderr

    def details(self) -> JsonObject:
        return {**super().details(), "returncode": self.returncode, "stderr": list(self.stderr)}


def _object(value: Any, context: str) -> JsonObject:
    if not isinstance(value, dict):
        raise DshProtocolError(f"{context} 必须为 JSON 对象")
    return value


def _str(obj: JsonObject, key: str) -> str:
    value = obj.get(key)
    if not isinstance(value, str):
        raise DshProtocolError(f"DSH 字段 {key} 必须为字符串")
    return value


def _text(content: list[JsonObject]) -> str:
    return "".join(_str(block, "text") for block in content if block.get("type") == "text")


def _text_params(session_id: str, text: str) -> JsonObject:
    return {"sessionId": session_id, "contentBlocks": [{"type": "text", "text": text}]}


async def _spawn(
    argv: Sequence[str], env: Mapping[str, str], *, cwd: Path | None = None,
) -> asyncio.subprocess.Process:
    return await asyncio.create_subprocess_exec(
        *argv, env=env, cwd=cwd, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE, limit=_FRAME_LIMIT,
    )


async def _stop_process(process: asyncio.subprocess.Process, timeout: float) -> None:
    if process.stdin is not None:
        process.stdin.close()
    try:
        await asyncio.wait_for(process.wait(), timeout)
        return
    except TimeoutError:
        if process.returncode is None:
            try:
                process.terminate()
            except ProcessLookupError:
                pass
    try:
        await asyncio.wait_for(process.wait(), timeout)
    except TimeoutError:
        if process.returncode is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
        await asyncio.wait_for(process.wait(), timeout)


class _Rpc:
    def __init__(
        self,
        process: asyncio.subprocess.Process,
        consume: Callable[[str, JsonObject, RpcId | None], JsonObject | None],
        request_timeout: float,
        env: Mapping[str, str],
    ) -> None:
        self.process = process
        self.consume = consume
        self.request_timeout = request_timeout
        self.stdin = process.stdin
        assert self.stdin is not None and process.stdout is not None and process.stderr is not None
        self.ring = _StderrRing(env)
        self._pending: dict[int, tuple[str, asyncio.Future[Any]]] = {}
        self._next_id = 0
        self._write_lock = asyncio.Lock()
        self._failure: DshSdkError | None = None
        self._closing = False
        self._stderr = asyncio.create_task(self.ring.drain(process.stderr))
        self._reader = asyncio.create_task(self._read(process.stdout))

    def process_error(self, message: str) -> DshProcessError:
        return DshProcessError(message, self.process.returncode, self.ring.snapshot())

    def _fail(self, error: DshSdkError) -> None:
        if self._failure is None:
            self._failure = error
        for _, future in self._pending.values():
            if not future.done():
                future.set_exception(self._failure)

    async def _send(self, message: JsonObject) -> None:
        if self._failure is not None:
            raise self._failure
        frame = json.dumps({"jsonrpc": "2.0", **message}, ensure_ascii=False).encode() + b"\n"
        async with self._write_lock:
            try:
                self.stdin.write(frame)
                await self.stdin.drain()
            except (OSError, RuntimeError) as cause:
                error = self.process_error("DSH SDK 输入通道已关闭")
                self._fail(error)
                raise error from cause

    async def call(
        self, method: str, params: JsonObject | None = None, *, wait: bool = False,
    ) -> Any:
        self._next_id += 1
        rpc_id = self._next_id
        future: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        message: JsonObject = {"id": rpc_id, "method": method}
        if params is not None:
            message["params"] = params
        self._pending[rpc_id] = (method, future)
        try:
            async with asyncio.timeout(None if wait else self.request_timeout):
                await self._send(message)
                return await future
        except TimeoutError as cause:
            raise self.process_error(f"DSH SDK 请求超时：{method}") from cause
        finally:
            self._pending.pop(rpc_id, None)
            if future.done() and not future.cancelled():
                future.exception()

    async def answer(self, rpc_id: RpcId, outcome: ApprovalOutcome) -> None:
        async with asyncio.timeout(self.request_timeout):
            await self._send({"id": rpc_id, "result": {"outcome": outcome}})

    async def _receive(self, frame: JsonObject) -> None:
        if frame.get("jsonrpc") != "2.0":
            raise DshProtocolError("DSH SDK 消息缺少 JSON-RPC 2.0 版本")
        rpc_id = frame.get("id")
        if rpc_id is not None and type(rpc_id) not in (str, int):
            raise DshProtocolError("DSH SDK 消息 ID 类型无效")
        if "method" in frame:
            response = self.consume(
                _str(frame, "method"), _object(frame.get("params", {}), "params"), rpc_id,
            )
            if response is not None:
                await self._send({"id": rpc_id, **response})
            return
        if type(rpc_id) is not int or rpc_id not in self._pending:
            return
        method, future = self._pending[rpc_id]
        if future.done():
            return
        if "error" in frame and "result" not in frame:
            error = _object(frame["error"], "error")
            _str(error, "message")
            future.set_exception(DshRpcError(method, error))
        elif "result" in frame and "error" not in frame:
            future.set_result(frame["result"])
        else:
            raise DshProtocolError(f"DSH SDK 响应缺少唯一的 result 或 error：{method}")

    async def _read(self, stream: asyncio.StreamReader) -> None:
        try:
            while line := await stream.readline():
                if line.strip():
                    await self._receive(_object(json.loads(line), "JSON-RPC frame"))
        except DshSdkError as error:
            self._fail(error)
        except (ValueError, OSError, KeyError, TypeError) as error:
            # 解析异常可能含有原始行，通过固定信息报告协议失败。
            self._fail(DshProtocolError(f"DSH SDK 标准输出格式无效：{type(error).__name__}"))
        else:
            if not self._closing:
                try:
                    async with asyncio.timeout(1):
                        await self.process.wait()
                        await asyncio.shield(self._stderr)
                except TimeoutError:
                    self._fail(self.process_error("DSH SDK 提前关闭标准输出"))
                except (OSError, ValueError):
                    self._fail(self.process_error("DSH SDK 退出时读取诊断失败"))
            self._fail(self.process_error("DSH SDK 进程已退出或关闭了标准输出"))
        # 协议失败后继续抽干管道，关闭仍可回收子进程。
        while await stream.read(4096):
            pass

    async def close(self, timeout: float) -> None:
        self._closing = True
        prior_failure = self._failure
        try:
            if prior_failure is None:
                async with asyncio.timeout(timeout):
                    await self.call("shutdown")
        except TimeoutError as error:
            raise self.process_error("DSH SDK shutdown 应答超时") from error
        finally:
            try:
                await _stop_process(self.process, timeout)
            finally:
                self._reader.cancel()
                self._stderr.cancel()
                await asyncio.gather(self._reader, self._stderr, return_exceptions=True)
                self._fail(self.process_error("DSH SDK 连接已关闭"))
        if prior_failure is not None:
            raise prior_failure
        if self.process.returncode != 0:
            raise self.process_error("DSH SDK 进程以非零状态退出")


async def _list_models(
    argv: Sequence[str], env: Mapping[str, str], *, request_timeout: float, shutdown_timeout: float,
) -> list[ProviderModelInfo]:
    process = await _spawn(argv, env)
    assert process.stdout is not None and process.stderr is not None
    ring = _StderrRing(env)
    stderr = asyncio.create_task(ring.drain(process.stderr))
    try:
        async with asyncio.timeout(request_timeout):
            line = await process.stdout.readline()
            extra = await process.stdout.readline()
            code = await process.wait()
            await stderr
    except TimeoutError as error:
        raise DshProcessError("DSH 模型清单查询超时", process.returncode,
                              ring.snapshot()) from error
    finally:
        try:
            await _stop_process(process, shutdown_timeout)
        finally:
            stderr.cancel()
            await asyncio.gather(stderr, return_exceptions=True)
    if code:
        raise DshProcessError("DSH 模型清单进程失败", code, ring.snapshot())
    if not line or extra:
        raise DshProtocolError("DSH 模型清单须返回一行 JSON")
    try:
        providers = json.loads(line)
    except (ValueError, UnicodeError) as error:
        raise DshProtocolError("DSH 模型清单返回无效 JSON") from error
    if not isinstance(providers, list):
        raise DshProtocolError("DSH 模型清单须返回 Provider 列表")
    result = []
    for entry in providers:
        provider = _object(entry, "Provider")
        name = _str(provider, "provider")
        models = provider.get("models")
        if not isinstance(models, list) or any(not isinstance(m, str) for m in models):
            raise DshProtocolError("DSH Provider 的 models 必须是模型标识列表")
        result.extend(ProviderModelInfo(name, model) for model in models)
    return result
