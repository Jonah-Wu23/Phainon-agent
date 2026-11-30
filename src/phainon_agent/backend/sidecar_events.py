import asyncio
import json
import secrets
from datetime import UTC, datetime
from uuid import uuid4

from aiohttp import web


def encode(message):
    return json.dumps(message, ensure_ascii=False, separators=(",", ":"))


class SidecarEvents:
    def __init__(self, store, output):
        self.store = store
        self.output = output
        self.stream_id = uuid4().hex
        self.sequence = 0
        self.tickets = set()
        self.listeners = set()

    def persist(self, cid, event, payload):
        if event.startswith('visual.'):
            channel = 'visual'
        elif event.startswith('voice.'):
            channel = 'voice'
        elif event.startswith(('character.', 'user.', 'conversation.')):
            channel = 'conversation'
        else:
            channel = 'execution'
        frame = self._frame(channel, event, payload)
        if event == 'visual.3d.lip_sync':
            return frame
        if event == 'usage.updated':
            frame = self.store.append_usage_event(cid, frame)
            if frame is None:
                return None
        else:
            frame['storage_cursor'] = self.store.append_event(cid, frame)
        if event in ('user.message', 'character.completed'):
            self.store.append_message(cid, {
                'message_id': payload['message_id'], 'text': payload['text'],
                'role': 'user' if event == 'user.message' else 'character',
                'timestamp': frame['timestamp'],
            })
        if event == 'visual.3d.embodiment':
            cue = {key: payload[key] for key in ('emotion', 'motion_tag', 'gaze_target') if key in payload}
            self.store.set_message_embodiment(cid, payload['message_id'], cue)
        if payload.get('task_id'):
            self.store.save_task(cid, payload['task_id'], {'event': event, **payload})
        return frame

    def _frame(self, channel, event, payload):
        self.sequence += 1
        return {'kind': 'event', 'stream_id': self.stream_id, 'sequence': self.sequence,
                'channel': channel, 'event': event, 'timestamp': datetime.now(UTC).isoformat(),
                'payload': payload}

    def signal(self, event, payload):
        self.publish(self._frame('remote', event, payload))

    def publish(self, frame):
        self.output(frame)
        for queue in self.listeners:
            if queue.full():
                # 远端消费者落后时，从持久游标重连补齐。
                while not queue.empty():
                    queue.get_nowait()
                queue.put_nowait(None)
            else:
                queue.put_nowait(frame)

    def connect(self, port):
        ticket = secrets.token_urlsafe(32)
        self.tickets.add(ticket)
        return {'url': f'ws://127.0.0.1:{port}/events', 'ticket': ticket}

    async def websocket(self, request):
        ws = web.WebSocketResponse(heartbeat=20)
        await ws.prepare(request)
        ticket = await ws.receive_str(timeout=5)
        if ticket not in self.tickets:
            await ws.close(code=1008)
            return ws
        self.tickets.remove(ticket)
        queue = asyncio.Queue()
        self.listeners.add(queue)

        async def publish():
            while True:
                await ws.send_str(encode(await queue.get()))

        sender = asyncio.create_task(publish())
        try:
            async for _ in ws:
                break
        finally:
            self.listeners.remove(queue)
            sender.cancel()
            await asyncio.gather(sender, return_exceptions=True)
        return ws
