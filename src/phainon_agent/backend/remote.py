import asyncio
import base64
import os
import socket
import wave
from datetime import UTC, datetime
from io import BytesIO
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import urlencode, urlsplit

import psutil
import qrcode
from aiohttp import web

from . import remote_media
from .remote_devices import PairingError, RemoteDevices
from .remote_events import RemoteEventView
from .sidecar_events import encode
from .sidecar_rpc import dispatch
from .tunnel import QuickTunnel

if TYPE_CHECKING:
    from .sidecar import Sidecar

_COOKIE = 'phainon_device'
_LAN_NETWORKS = tuple(map(IPv4Network, ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')))
_CONTROL = {
    'steer': ('execution.steer', ('turn_id', 'text')),
    'followup': ('execution.followup', ('turn_id', 'text')),
    'cancel': ('execution.cancel', ('turn_id',)),
    'approve': ('approval.resolve', ('approval_id', 'outcome')),
}
_SECURITY_HEADERS = {
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; "
                               "media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'",
}


def lan_interfaces() -> list[dict[str, str]]:
    stats = psutil.net_if_stats()
    interfaces = []
    for name, entries in psutil.net_if_addrs().items():
        if name not in stats or not stats[name].isup:
            continue
        for entry in entries:
            if entry.family == socket.AF_INET and any(IPv4Address(entry.address) in net for net in _LAN_NETWORKS):
                interfaces.append({'name': name, 'ip': entry.address})
    return sorted(interfaces, key=lambda entry: IPv4Address(entry['ip']))


def _qr(address: str, code: str) -> str:
    # 配对码放在 URL 片段，浏览器不会把它带进 HTTP 请求或 Referer。
    image = qrcode.make(address + '/#' + urlencode({'code': code}))
    content = BytesIO()
    image.save(content, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(content.getvalue()).decode('ascii')


class RemoteService:
    def __init__(self, sidecar: 'Sidecar') -> None:
        self.sidecar = sidecar
        self.active_requests = 0
        self.devices = RemoteDevices(sidecar.store)
        self.event_view = RemoteEventView(sidecar.connections)
        self.tunnel = QuickTunnel(self.changed)
        self.mode = 'off'
        self.lan_ip: str | None = None
        self._url: str | None = None
        self._runner: web.AppRunner | None = None
        self._error: str | None = None
        self._pairing: dict | None = None
        self._scope: str | None = None
        self._artwork: dict | None = None
        self._portraits: dict | None = None
        self._revision = 0
        self._sockets: dict[str, set[web.WebSocketResponse]] = {}
        self._static = Path(os.environ.get('PHAINON_MOBILE_DIST') or Path.cwd() / 'desktop/dist/mobile')

    @property
    def address(self) -> str | None:
        return self.tunnel.state['url'] if self.mode == 'tunnel' else self._url

    def changed(self) -> None:
        self.sidecar.events.signal('remote.status.changed', {'conversation_id': ''})

    def status(self) -> dict:
        pairing = self._pairing
        if pairing and datetime.fromisoformat(pairing['expires_at']) <= datetime.now(UTC):
            self._pairing = pairing = None
        address = self.address
        tunnel = self.tunnel.state
        return {'mode': self.mode, 'address': address, 'lan_ip': self.lan_ip, 'interfaces': lan_interfaces(),
                'state': tunnel['state'] if self.mode == 'tunnel' else ('failed' if self._error else
                                                                       'ready' if address else 'off'),
                'error': tunnel['error'] if self.mode == 'tunnel' else self._error,
                'pairing': ({**pairing, 'qr': _qr(address, pairing['code'])} if pairing and address else None),
                'devices': self.devices.list()}

    async def configure(self, mode: str, lan_ip: str | None = None) -> dict:
        if mode not in ('off', 'lan', 'tunnel'):
            raise ValueError('请选择局域网或公网隧道')
        if mode == 'lan':
            options = [entry['ip'] for entry in lan_interfaces()]
            lan_ip = lan_ip or (options[0] if options else None)
            if lan_ip not in options:
                raise ValueError('电脑没有可用的局域网 IPv4 地址，请检查网络连接')
        if self.mode == mode and self.lan_ip == lan_ip and self.address:
            return self.status()
        await self.close()
        self.mode, self.lan_ip = mode, lan_ip if mode == 'lan' else None
        self._error = None
        if mode == 'off':
            self.changed()
            return self.status()
        self._runner = web.AppRunner(self._app(), access_log=None, shutdown_timeout=1)
        await self._runner.setup()
        try:
            await web.TCPSite(self._runner, self.lan_ip or '127.0.0.1', 0).start()
        except OSError as exc:
            await self._runner.cleanup()
            self._runner = None
            self._error = str(exc)
            self.changed()
            return self.status()
        port = self._runner.addresses[0][1]
        if mode == 'lan':
            self._url = f'http://{self.lan_ip}:{port}'
        else:
            await self.tunnel.start(port)
        self.changed()
        return self.status()

    def issue(self) -> dict:
        if not self.address:
            raise ValueError('远程服务就绪后才能生成配对码')
        self._pairing = self.devices.issue()
        self.changed()
        return self.status()

    async def revoke(self, device_id: str) -> dict:
        if not self.devices.revoke(device_id):
            raise ValueError('找不到该远程设备')
        await self._disconnect(self._sockets.get(device_id, ()), 4401, '设备已吊销')
        self.changed()
        return self.status()

    async def select(self, cid: str | None, picture: dict | None, portraits: dict | None = None) -> None:
        if cid is not None and cid not in self.sidecar.contexts:
            raise ValueError('请先在电脑打开要共享的会话')
        changed_session = cid != self._scope
        if not changed_session and picture == self._artwork and portraits == self._portraits:
            return
        self._scope, self._artwork, self._portraits = cid, picture if cid else None, portraits if cid else None
        self._revision += 1
        if changed_session:
            await self._disconnect(self._all_sockets(), 4000, '电脑已切换共享会话')
        else:
            self.sidecar.events.signal('remote.artwork.changed', {'conversation_id': cid, 'revision': self._revision})

    async def remove_conversation(self, cid: str) -> None:
        if cid == self._scope:
            await self.select(None, None)

    def _all_sockets(self) -> tuple[web.WebSocketResponse, ...]:
        return tuple(ws for sockets in self._sockets.values() for ws in sockets)

    @staticmethod
    async def _disconnect(sockets, code: int, message: str) -> None:
        await asyncio.gather(*(ws.close(code=code, message=message.encode()) for ws in tuple(sockets)))

    async def close(self) -> None:
        self.mode, self._url, self._pairing = 'off', None, None
        self.devices.clear_code()
        await self._disconnect(self._all_sockets(), 1001, '电脑关闭了远程服务')
        await self.tunnel.stop()
        if self._runner is not None:
            await self._runner.cleanup()
            self._runner = None

    def _authorize(self, request) -> str:
        if not self.address or not (device := self.devices.authorize(request.cookies.get(_COOKIE, ''))):
            raise web.HTTPUnauthorized(text='设备未配对、授权已过期或已被吊销')
        return device

    def _guard(self, request, cid: str):
        def check():
            self._authorize(request)
            self._context(cid)
        return check

    def _context(self, expected: str | None):
        if not expected or expected != self._scope:
            raise web.HTTPConflict(text='电脑已切换会话，请同步当前信笺')
        return self.sidecar.contexts[expected]

    def _app(self) -> web.Application:
        @web.middleware
        async def guard(request, handler):
            try:
                # 内网和公网均不接受来自其它页面的凭据请求，包括 WebSocket。
                origin = request.headers.get('Origin')
                if origin:
                    scheme = request.scheme
                    if request.remote in ('127.0.0.1', '::1'):
                        # 本机反代保留 Host，可转发 TLS 终止前的协议。
                        forwarded = request.headers.get('X-Forwarded-Proto')
                        if forwarded in ('http', 'https'):
                            scheme = forwarded
                    if origin != f'{scheme}://{request.host}':
                        raise web.HTTPForbidden(text='只接受当前信笺页面的请求')
                if self.sidecar.updating:
                    raise web.HTTPServiceUnavailable(text='桌面端正在安装更新。')
                # 常驻事件订阅随远程服务一起关闭，其他请求须先完成。
                active = request.path != '/remote/events'
                self.active_requests += int(active)
                try:
                    response = await handler(request)
                finally:
                    self.active_requests -= int(active)
            except web.HTTPException as exc:
                response = web.json_response({'code': exc.status, 'message': exc.text}, status=exc.status)
            except (ValueError, EOFError, wave.Error) as exc:
                response = self._error_response(exc, 400)
            except FileNotFoundError as exc:
                response = self._error_response(exc, 404)
            except KeyError:
                response = web.json_response({'code': 400, 'message': '请求缺少必要字段'}, status=400)
            except (ConnectionError, asyncio.CancelledError):
                raise
            except Exception as exc:
                response = self._error_response(exc, 502)
            if not response.prepared:
                for key, value in _SECURITY_HEADERS.items():
                    response.headers.setdefault(key, value)
            return response

        app = web.Application(client_max_size=remote_media.MAX_WAV_BYTES, middlewares=[guard])
        routes = app.router
        routes.add_get('/', self._index)
        root = self._static / 'assets'
        if root.is_dir():
            routes.add_static('/assets', root, follow_symlinks=False)
        fonts = self._static / 'fonts'
        if fonts.is_dir():
            routes.add_static('/fonts', fonts, follow_symlinks=False)
        routes.add_post('/remote/pair', self._claim)
        routes.add_get('/remote/session', self._session)
        routes.add_get('/remote/events', self._events)
        routes.add_get('/remote/artwork', self._picture)
        routes.add_get('/remote/avatar/{emotion}', self._avatar)
        routes.add_post('/remote/message', self._message)
        routes.add_post('/remote/action/{action}', self._action)
        routes.add_post('/remote/voice/input', self._recording)
        routes.add_get('/remote/voice/{message_id}', self._speech)
        return app

    def _error_response(self, exc: Exception, status: int) -> web.Response:
        return web.json_response({'code': type(exc).__name__, 'message': self.event_view.clean(str(exc))}, status=status)

    async def _index(self, _request):
        path = self._static / 'index.html'
        if not path.is_file():
            raise web.HTTPServiceUnavailable(text='电脑还没有构建手机信笺页面')
        return web.FileResponse(path)

    async def _claim(self, request):
        if not self.address:
            raise web.HTTPServiceUnavailable(text='远程服务未就绪')
        payload = await request.json()
        if not isinstance(payload, dict) or not all(isinstance(payload.get(key), str) for key in ('code', 'name')):
            raise ValueError('配对需要配对码与设备名')
        try:
            token, device = self.devices.claim(payload['code'], payload['name'])
        except PairingError as exc:
            if exc.code in ('expired_code', 'code_exhausted'):
                self._pairing = None
                self.changed()
            return web.json_response({'code': exc.code, 'message': str(exc)}, status=400)
        self._pairing = None
        response = web.json_response(device)
        response.set_cookie(_COOKIE, token, max_age=30 * 24 * 60 * 60, httponly=True,
                            secure=urlsplit(self.address).scheme == 'https', samesite='Strict', path='/')
        self.changed()
        return response

    async def _session(self, request):
        self._authorize(request)
        ctx = self.sidecar.contexts.get(self._scope)
        if ctx is None:
            return web.json_response({'conversation': None, 'artwork': None})
        history = self.sidecar.store.list_messages(ctx.conversation_id)
        profile = ctx.character_profile()
        theme = self.sidecar.library.remote_presentation(profile)
        art = self._artwork
        artwork = {**{k: v for k, v in art.items() if k != 'file'}, 'revision': self._revision} if art else None
        return web.json_response({'conversation': {
            'conversation_id': ctx.conversation_id, 'timeline_id': ctx.timeline_id, 'character_id': ctx.character_id,
            'character_name': profile.name,
            'assistant_name': self.sidecar.library.assistant_name(ctx.character_id),
            'theme_skin': theme['skin'], 'theme_mode': theme['mode'], 'theme_tokens': theme['tokens'],
            'permission_preset': ctx.permission_preset, 'messages': self.event_view.clean(history),
            'event_stream_id': self.sidecar.events.stream_id,
        }, 'artwork': artwork})

    async def _events(self, request):
        device = self._authorize(request)
        cid = self._scope
        cursor = int(request.query.get('after', 0)) if request.query.get('conversation_id') == cid else 0
        if cursor < 0 or cursor >= 2**63:
            raise ValueError('事件游标无效')
        ctx = self.sidecar.contexts.get(cid)
        workspace = ctx.project.cwd.resolve() if ctx else Path.cwd().resolve()
        ws = web.WebSocketResponse(heartbeat=20, max_msg_size=1024)
        events = self.sidecar.events
        queue: asyncio.Queue = asyncio.Queue(maxsize=256)
        await ws.prepare(request)
        if cid != self._scope or self.devices.authorize(request.cookies.get(_COOKIE, '')) != device:
            await ws.close(code=4401)
            return ws
        sockets = self._sockets.setdefault(device, set())
        sockets.add(ws)
        events.listeners.add(queue)
        replay = self.sidecar.store.list_events(cid, after=cursor) if cid else []

        token = request.cookies[_COOKIE]

        async def watch_authorization():
            while True:
                await asyncio.sleep(20)
                if not self.address or self.devices.authorize(token, touch=False) != device:
                    await ws.close(code=4401, message=b'authorization expired')
                    return

        async def send():
            await ws.send_json({'kind': 'ready', 'stream_id': events.stream_id,
                                'conversation_id': cid, 'storage_cursor': cursor})
            last = cursor
            for frame in replay:
                last = frame['storage_cursor']
                if view := self.event_view.frame(frame, cid, workspace):
                    await ws.send_str(encode(view))
            await ws.send_json({'kind': 'replay-complete', 'stream_id': events.stream_id,
                                'conversation_id': cid, 'storage_cursor': last})
            while True:
                frame = await queue.get()
                if frame is None:
                    await ws.close(code=1013, message=b'resync')
                    break
                if 'storage_cursor' in frame:
                    if frame['storage_cursor'] <= last:
                        continue
                    last = frame['storage_cursor']
                if frame['event'] == 'remote.artwork.changed' and frame['payload']['conversation_id'] == cid:
                    await ws.send_str(encode(frame))
                elif view := self.event_view.frame(frame, cid, workspace):
                    await ws.send_str(encode(view))

        tasks = tuple(asyncio.create_task(coro) for coro in (send(), ws.receive(), watch_authorization()))
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            events.listeners.discard(queue)
            sockets.discard(ws)
            if not sockets:
                self._sockets.pop(device, None)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await ws.close()
        return ws

    async def _picture(self, request):
        self._authorize(request)
        self._context(request.query.get('conversation_id'))
        if not self._artwork:
            raise FileNotFoundError('电脑没有选出可用的静息官图')
        return await remote_media.artwork(self.sidecar.desktop_preferences.read().gallery_dir, self._artwork['file'])

    async def _avatar(self, request):
        self._authorize(request)
        ctx = self._context(request.query.get('conversation_id'))
        emotion = request.match_info['emotion']
        portraits = self._portraits or {}
        recipe = portraits.get(emotion) or portraits.get('neutral')
        gallery_dir = self.sidecar.desktop_preferences.read().gallery_dir
        return await remote_media.avatar(self.sidecar.library, ctx.character_id, ctx.timeline_id, emotion, recipe, gallery_dir)

    async def _message(self, request):
        self._authorize(request)
        data = await request.json()
        text = data['text']
        if not isinstance(text, str) or not text.strip() or len(text) > 40_000:
            raise ValueError('请发送 1–40000 个字符的信笺')
        cid = data['conversation_id']
        return web.json_response(await self.sidecar.enqueue(self._context(cid), text, guard=self._guard(request, cid)))

    async def _action(self, request):
        self._authorize(request)
        action = request.match_info['action']
        if action not in _CONTROL:
            raise web.HTTPNotFound(text='手机端不提供该操作')
        method, keys = _CONTROL[action]
        data = await request.json()
        ctx = self._context(data['conversation_id'])
        params = {key: data[key] for key in keys}
        if action == 'approve' and params['outcome'] not in ('allowed-once', 'rejected', 'cancelled'):
            raise ValueError('请选择允许一次、拒绝或取消')
        cid = ctx.conversation_id
        result = await dispatch(self.sidecar, method, {**params, 'conversation_id': cid}, guard=self._guard(request, cid))
        return web.json_response(result)

    async def _recording(self, request):
        self._authorize(request)
        cid = request.query.get('conversation_id')
        self._context(cid)
        text = await remote_media.accept_recording(request, self.sidecar.voice_session().transcribe_remote)
        result = await self.sidecar.enqueue(self._context(cid), text, guard=self._guard(request, cid))
        return web.json_response({**result, 'text': self.event_view.clean(text)})

    async def _speech(self, request):
        self._authorize(request)
        cid = request.query.get('conversation_id')
        ctx = self._context(cid)
        message_id = request.match_info['message_id']
        message = next((entry for entry in self.sidecar.store.list_messages(cid)
                        if entry['message_id'] == message_id and entry['role'] == 'character'), None)
        if not message:
            raise web.HTTPNotFound(text='找不到可朗读的白厄回信')

        def still_authorized():
            self._authorize(request)
            self._context(cid)

        text = self.event_view.clean(message['text'])
        return await remote_media.stream_speech(request, text, self.sidecar.voice_session().stream_remote(ctx, text),
                                                still_authorized)
