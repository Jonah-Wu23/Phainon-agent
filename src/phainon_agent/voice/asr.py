import asyncio
from collections.abc import AsyncIterable, AsyncIterator
from uuid import uuid4

from aiohttp import ClientSession, ClientTimeout, WSMsgType

from .contracts import INPUT_RATE, VoiceEvent

ASR_MODEL = 'qwen-audio-3.1-asr-flash-streaming'


async def transcribe(audio: AsyncIterable[bytes], url: str, api_key: str) -> AsyncIterator[VoiceEvent]:
    stream = aiter(audio)
    first = await anext(stream, None)
    if first is None:
        return
    async with ClientSession(timeout=ClientTimeout(total=None, sock_connect=15)) as client:
        async with client.ws_connect(url, headers={'Authorization': f'Bearer {api_key}'}) as ws:
            task_id = uuid4().hex

            async def control(action: str, payload: dict) -> None:
                await ws.send_json({
                    'header': {'action': action, 'task_id': task_id, 'streaming': 'duplex'}, 'payload': payload,
                })

            async def receive() -> tuple[str, dict]:
                frame = await ws.receive()
                if frame.type == WSMsgType.ERROR:
                    raise frame.data
                if frame.type != WSMsgType.TEXT:
                    raise ConnectionError(f'百炼 ASR 未结束便关闭连接（{ws.close_code}）')
                packet = frame.json()
                header = packet['header']
                if header['task_id'] != task_id:
                    raise RuntimeError('百炼 ASR 返回了其他任务的事件')
                name = header['event']
                if name == 'task-failed':
                    raise RuntimeError(f"百炼 ASR 失败（{header.get('error_code')}）：{header.get('error_message', '')}")
                return name, packet.get('payload') or {}

            async def send() -> None:
                await ws.send_bytes(first)
                async for data in stream:
                    await ws.send_bytes(data)
                await control('finish-task', {'input': {}})

            await control('run-task', {
                'task_group': 'audio', 'task': 'asr', 'function': 'recognition', 'model': ASR_MODEL,
                'parameters': {'format': 'pcm', 'sample_rate': INPUT_RATE}, 'input': {},
            })
            async with asyncio.timeout(15):
                started, _ = await receive()
            if started != 'task-started':
                raise RuntimeError(f'百炼 ASR 未返回任务开始事件：{started}')

            sender = asyncio.create_task(send(), name='dashscope:send-audio')
            receiver = None
            confirmed: dict[tuple[int, int], str] = {}
            pending = text = ''
            try:
                while True:
                    receiver = asyncio.create_task(receive(), name='dashscope:receive-asr')
                    await asyncio.wait({sender, receiver}, return_when=asyncio.FIRST_COMPLETED)
                    if sender.done():
                        await sender
                    async with asyncio.timeout(15 if sender.done() else None):
                        name, payload = await receiver
                    if name == 'task-finished':
                        break
                    if name != 'result-generated':
                        continue
                    sentence = (payload.get('output') or {}).get('sentence') or {}
                    if sentence.get('heartbeat') or not sentence.get('text'):
                        continue
                    pending = sentence['text']
                    if sentence.get('end_time') is not None:
                        confirmed[sentence['begin_time'], sentence['end_time']] = pending
                        pending = ''
                    # 同一句的中间结果会修正 begin_time，只有句末时间戳可用于归档。
                    partial = (''.join(confirmed[key] for key in sorted(confirmed)) + pending).strip()
                    if partial != text:
                        text = partial
                        yield VoiceEvent('partial', text)
                if pending:
                    raise RuntimeError('百炼 ASR 已结束，但仍有未确认的语句')
                if text:
                    yield VoiceEvent('final', text)
            finally:
                tasks = [task for task in (sender, receiver) if task is not None]
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
