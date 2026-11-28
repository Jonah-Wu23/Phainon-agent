import asyncio
import json
import os
import secrets
import sys
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from aiohttp import web
from filelock import FileLock, Timeout

from phainon_agent.core.evidence import ExecutionEvidence
from phainon_agent.core.execution import EngineSessionRef, ModelSelection, NormalizedEngineEvent, ProjectRef
from phainon_agent.core.orchestrator import ConversationContext, Orchestrator
from phainon_agent.backend.connections import ConnectionService
from phainon_agent.backend.desktop_preferences import DesktopPreferenceStore
from phainon_agent.drivers.execution.dsh_sdk import DshProcessError
from phainon_agent.storage.sqlite import SQLiteStore


def encode(message):
    return json.dumps(message, ensure_ascii=False, separators=(",", ":"))


class Sidecar:
    def __init__(self, store, output, library_path):
        self.library_path = library_path
        from .library import CharacterLibrary
        self.library = CharacterLibrary(library_path.parent / 'characters', legacy_root=library_path)
        self.store = store
        self.output = output
        self.stream = uuid4().hex
        self.sequence = 0
        self.contexts = {}
        self.tasks = {}
        self.completed_replies = {}
        self.diagnostics = {}
        self.tickets = set()
        self.listeners = set()
        self.runner = None
        self.port = None
        self.connections = ConnectionService(store)
        self.desktop_preferences = DesktopPreferenceStore(store)
        self.engines = {}
        self.route_pending = False
        self.route_lock = asyncio.Lock()
        self.repairing = set()
        self.engine = None
        self.voice = None

    async def refresh_route(self):
        async with self.route_lock:
            if self.route_pending and not self.tasks and not self.repairing:
                previous = self.connections.current_pair
                if previous is not None and self.connections.drivers() is not previous:
                    await self.connections.release(previous)
                self.route_pending = False

    def orchestrator(self, ctx):
        if self.engine is not None:
            return self.engine
        cid = ctx.conversation_id
        previous = self.engines.get(cid)
        if previous and self.tasks.get(cid):
            return previous
        if self.route_pending:
            raise ValueError('连接设置正在切换，请在当前回合结束后重试')
        pair = self.connections.drivers()
        route_id = self.connections.execution_route_id()
        if (previous and ctx.execution_route_id == route_id and previous.execution is pair.execution
                and previous.dialogue is pair.dialogue):
            return previous
        changed_route = ctx.execution_route_id and ctx.execution_route_id != route_id
        incompatible_driver = (
            (previous is not None and previous.execution is not pair.execution)
            or (ctx.engine_session is not None and ctx.engine_session.driver_id != pair.execution.driver_id)
        )
        if changed_route or incompatible_driver:
            ctx.engine_session = None
            ctx._engine_ready = False
            ctx.model_override = None
        if ctx.execution_route_id != route_id or incompatible_driver:
            ctx.execution_route_id = route_id
            self.save(ctx)
        engine = Orchestrator(pair.dialogue, pair.execution, memory_store=self.store,
                              save_dialogue_reply=self.completed_replies.__setitem__)
        self.engines[cid] = engine
        return engine

    def save(self, ctx):
        ref = ctx.engine_session
        self.store.save_conversation(ctx.conversation_id, {
            'conversation_id': ctx.conversation_id, 'project_path': str(ctx.project.cwd),
            'character_id': ctx.character_id, 'timeline_id': ctx.timeline_id, 'permission_preset': ctx.permission_preset,
            'model_override': asdict(ctx.model_override) if ctx.model_override else None,
            'execution_route_id': ctx.execution_route_id,
            'engine_session': {'driver_id': ref.driver_id, 'session_id': ref.session_id,
                               'model': asdict(ref.model)} if ref else None,
        })

    def open(self, p):
        cid = p.get('conversation_id') or uuid4().hex
        saved = self.store.get_conversation(cid)
        if cid not in self.contexts:
            source = saved or p
            path = Path(source['project_path']).absolute()
            if not path.is_dir():
                raise ValueError('请选择现有项目目录')
            character_id = source.get('character_id', 'phainon')
            profile = self.library.resolve_character(character_id, source.get('timeline_id'))
            timeline = profile.timeline_id
            stored = source.get('engine_session') if saved else None
            ref = EngineSessionRef(stored['driver_id'], stored['session_id'], path,
                                   ModelSelection(**stored['model'])) if stored else None
            ctx = ConversationContext(cid, ProjectRef(path), timeline,
                                      source.get('permission_preset','workspace-write') if saved else 'workspace-write', ref)
            ctx.execution_route_id = source.get('execution_route_id')
            ctx.character_id = character_id
            ctx.profile = profile
            ctx.read_history = lambda: self.history(ctx)
            if selection := source.get('model_override'):
                ctx.model_override = ModelSelection(**selection)
            self.contexts[cid] = ctx
            self.save(ctx)
        return {**self.store.get_conversation(cid), 'event_stream_id': self.stream,
                'messages': self.store.list_messages(cid)}

    async def emit(self, ctx, event, payload):
        cid = ctx.conversation_id
        payload = {**payload, 'conversation_id': cid}
        if event in ('execution.followup.failed', 'conversation.failed', 'character.verdict.failed') and 'message' in payload:
            payload['message'] = self.connections.redact_error(payload['message'])
        self.sequence += 1
        channel = ('visual' if event.startswith('visual.') else 'voice' if event.startswith('voice.')
                   else 'conversation' if event.startswith(('character.', 'user.', 'conversation.')) else 'execution')
        msg = {'kind':'event', 'stream_id':self.stream, 'sequence':self.sequence, 'channel':channel,
               'event':event, 'timestamp':datetime.now(UTC).isoformat(), 'payload':payload}
        if event == 'usage.updated':
            msg = self.store.append_usage_event(cid, msg)
            if msg is None:
                return
        else:
            msg['storage_cursor'] = self.store.append_event(cid, msg)
        if event in ('user.message','character.completed'):
            message = {'message_id': payload['message_id'], 'text': payload['text'],
                       'role': 'user' if event == 'user.message' else 'character',
                       'timestamp': msg['timestamp']}
            if event == 'character.completed':
                message['embodiment'] = payload['embodiment']
                if (reply := self.completed_replies.pop(payload['message_id'], None)) is not None:
                    message['dialogue_json'] = reply.model_dump_json(exclude_unset=True)
            self.store.append_message(cid, message)
        if payload.get('task_id'):
            self.store.save_task(cid, payload['task_id'], {'event':event, **payload})
        if event in ('delegation.dispatched', 'permission.changed'):
            self.save(ctx)
        self.output(msg)
        for queue in self.listeners:
            queue.put_nowait(msg)
        if self.voice and event in ('user.message', 'character.completed'):
            await self.voice.on_conversation_event(ctx,event,payload)
        diagnostic = payload.get('diagnostic') or {}
        if (event == 'tool.completed' and not payload.get('replay_of') and ctx.engine_session
                and diagnostic.get('code') == 'workspace_permission_required'
                and payload.get('engine_session_id') == ctx.engine_session.session_id):
            did = uuid4().hex
            self.diagnostics[did] = (cid, payload['turn_id'], payload['tool_call_id'],
                                     self.engine or self.engines[cid], ctx.engine_session)
            await self.emit(ctx, 'workspace.permission.required', {**diagnostic, 'diagnostic_id':did,
                            'turn_id':payload['turn_id'], 'tool_call_id':payload['tool_call_id'],
                            'project_path':str(ctx.project.cwd), 'summary':'Windows 沙箱需要项目目录权限',
                            'detail':'确认后为当前账户补充此项目目录的完全控制权限。'})

    def history(self, ctx):
        return self.store.dialogue_history(ctx.conversation_id)

    def start_task(self, ctx, slot, operation, *args, **kwargs):
        cid = ctx.conversation_id
        tasks = self.tasks.setdefault(cid, {})

        async def emit(event, payload):
            await self.emit(ctx, event, payload)

        async def run():
            try:
                await operation(ctx, *args, emit=emit, **kwargs)
            except Exception as exc:
                error = {'code':type(exc).__name__, 'message':self.connections.redact_error(str(exc))}
                if turn_id := getattr(exc, 'phainon_turn_id', None):
                    error['turn_id'] = turn_id
                if not isinstance(slot, str):
                    await emit('conversation.failed', error)
                else:
                    await emit('execution.followup.failed', {**error, 'source_turn_id':slot})
            finally:
                del tasks[slot]
                if not tasks:
                    del self.tasks[cid]
                    await self.refresh_route()

        tasks[slot] = asyncio.create_task(run())

    async def enqueue(self, ctx, text):
        cid = ctx.conversation_id
        if cid in self.repairing:
            raise ValueError('正在为原工具调用修复权限')
        await self.refresh_route()
        slot = ('message', uuid4().hex) if cid in self.tasks else None
        self.start_task(ctx, slot, self.orchestrator(ctx).send, text, history=lambda: self.history(ctx))
        return {'accepted':True}

    async def recover_verdicts(self, ctx, messages):
        if ctx.conversation_id in self.tasks:
            return
        saved = {msg['message_id']: msg for msg in messages if msg['role'] == 'character'}
        pending = {}
        for frame in self.store.list_events(ctx.conversation_id):
            event, payload = frame['event'], frame['payload']
            turn_id = payload.get('turn_id')
            if event == 'character.verdict.started':
                attempt = payload.get('attempt_id') or f"{frame['stream_id']}:{frame['sequence']}"
                pending[turn_id] = (frame, attempt, None)
                continue
            if turn_id not in pending:
                continue
            start, attempt, answer = pending[turn_id]
            received_attempt = payload.get('attempt_id')
            # 旧记录按同一事件流中的裁决起止范围配对。
            if received_attempt is None and 'attempt_id' not in start['payload'] and frame['stream_id'] == start['stream_id']:
                received_attempt = attempt
            if received_attempt != attempt:
                continue
            if event in ('character.verdict.completed', 'character.verdict.failed',
                         'conversation.failed', 'execution.followup.failed'):
                del pending[turn_id]
            elif event == 'character.completed':
                if msg := saved.get(payload['message_id']):
                    pending[turn_id] = (start, attempt, msg)
        for turn_id, (_, attempt, answer) in pending.items():
            ids = {'turn_id': turn_id, 'attempt_id': attempt}
            if answer is not None:
                await self.emit(ctx, 'character.verdict.completed', {**ids, 'text': answer['text']})
            else:
                await self.emit(ctx, 'character.verdict.failed', {**ids, 'code': 'VerdictInterrupted',
                                'message': '上次裁决在角色答复保存前中断。可以仅重试裁决。'})

    async def retry_verdict(self, ctx, turn_id):
        cid = ctx.conversation_id
        if cid in self.tasks:
            raise ValueError('请等当前会话回合结束后再补发裁决')
        frames = self.store.list_events(cid)
        task_frames = [frame for frame in frames if frame['payload'].get('turn_id') == turn_id]
        attempts = [frame for frame in task_frames if frame['event'] == 'character.verdict.started']
        terminal = next((frame for frame in task_frames if frame['event'] == 'turn.completed'), None)
        if not terminal or not attempts or attempts[0]['storage_cursor'] <= terminal['storage_cursor']:
            raise ValueError('找不到该任务已完成的执行与裁决记录')
        if any(frame['event'] == 'character.verdict.completed' for frame in task_frames):
            raise ValueError('这次执行已经收到白厄的裁决')
        failures = {'character.verdict.failed', 'conversation.failed', 'execution.followup.failed'}
        if not any(frame['event'] in failures and frame['storage_cursor'] > attempts[-1]['storage_cursor']
                   for frame in task_frames):
            raise ValueError('这次裁决没有可重试的失败记录')
        evidence = ExecutionEvidence(workspace=ctx.project.cwd)
        for frame in task_frames:
            if frame['storage_cursor'] > terminal['storage_cursor']:
                break
            if frame['event'] in ('tool.started', 'tool.output', 'tool.completed', 'turn.completed'):
                evidence.observe(NormalizedEngineEvent(frame['event'], turn_id, frame['payload']))
        cutoff = sum(frame['event'] in ('user.message', 'character.completed')
                     and frame['storage_cursor'] < attempts[0]['storage_cursor'] for frame in frames)
        history = self.history(ctx)[:cutoff]
        if self.engine is not None:
            engine = self.engine
        else:
            pair = self.connections.drivers()
            # 复用对话线路，保留原执行会话绑定，不打开运行时会话。
            engine = Orchestrator(pair.dialogue, pair.execution, memory_store=self.store,
                                  save_dialogue_reply=self.completed_replies.__setitem__)
        self.start_task(ctx, ('verdict', turn_id), engine.retry_verdict, turn_id, evidence, history)
        return {'accepted': True}

    async def dispatch(self, method, p):
        if method == 'conversation.open':
            opened = self.open(p)
            await self.recover_verdicts(self.contexts[opened['conversation_id']], opened['messages'])
            return opened
        if method == 'library.models.list':
            return await self.connections.list_models({'channel': 'dsh_subscription'})
        if method == 'settings.desktop.get':
            return self.desktop_preferences.read().public()
        if method == 'settings.desktop.save':
            return self.desktop_preferences.save(p).public()
        if method in ('settings.voice.bind', 'settings.voice.preview'):
            character = self.library.resolve_character(p['character_id'], p.get('timeline_id'))
            character_id, timeline = p['character_id'], character.timeline_id
            if method == 'settings.voice.bind':
                return self.desktop_preferences.set_voice(character_id, timeline, p['voice']).public()
            await self.voice_session().preview(character_id, timeline)
            return {'played': True}
        if method == 'settings.connections.get':
            return self.connections.get_settings()
        if method == 'settings.connections.save':
            saved = self.connections.save_settings(p)
            self.route_pending = True
            await self.refresh_route()
            return {**saved, 'effective_after_active_turn': self.route_pending}
        if method == 'settings.connections.models':
            return await self.connections.list_models(p)
        if method == 'settings.connections.test':
            return await self.connections.test_connection(p)
        if method == 'settings.connections.probe':
            return self.connections.probe_dsh(p)
        if method == 'settings.connections.open_destination':
            from .connection_destinations import open_connection_destination
            configured = p.get('dsh_exe', '').strip()
            open_connection_destination(p['destination'], configured)
            return {'opened': True}
        if method == 'library.outfits.import':
            return self.library.import_outfit(p['character_id'], Path(p['path']), p.get('outfit_id'))
        if method == 'library.outfits.select':
            return self.library.select_outfit(p['character_id'], p['outfit_id'], p.get('timeline_id'))
        if method == 'library.pixel.bind':
            return self.library.bind_pixel(p['character_id'], Path(p['path']))
        if method == 'library.pet.bind':
            return self.library.bind_pet(p['character_id'], Path(p['path']))
        if method == 'library.avatar.bind':
            return self.library.bind_avatar(p['character_id'], p['emotion'], Path(p['path']), crop=p.get('crop'))
        if method == 'library.stage.assets':
            return self.library.stage_assets(p.get('character_id', 'phainon'), p.get('timeline_id'))
        if method == 'library.theme.set':
            return self.library.set_theme(p['character_id'], p['theme'])
        if method == 'library.cards.list':
            return self.library.list_cards()
        if method == 'library.cards.import':
            return self.library.import_card(Path(p['path']))
        if method == 'library.cards.export':
            return self.library.export_card(p['card_id'], Path(p['path']))
        if method == 'conversation.list':
            return self.store.list_conversations()
        if method == 'events.connect':
            token = secrets.token_urlsafe(32)
            self.tickets.add(token)
            return {'url':f'ws://127.0.0.1:{self.port}/events', 'ticket':token}
        cid = p['conversation_id']
        ctx = self.contexts[cid]
        if cid in self.repairing and method != 'events.list':
            raise ValueError('正在为原工具调用修复权限')
        if method == 'events.list':
            return self.store.list_events(cid,after=p.get('after',0))
        if method == 'conversation.send':
            return await self.enqueue(ctx,p['text'])
        if method.startswith('voice.'):
            return await self.voice_session().dispatch(ctx, method, p)
        await self.refresh_route()
        async with self.route_lock:
            if method == 'conversation.verdict.retry':
                return await self.retry_verdict(ctx, p['turn_id'])
            return await self.control(ctx, method, p)

    def voice_session(self):
        if self.voice is None:
            from .voice_session import VoiceSession
            self.voice = VoiceSession(emit=self.emit, send=self.enqueue, preferences=self.desktop_preferences.read)
        return self.voice

    async def control(self, ctx, method, p):
        cid = ctx.conversation_id
        if method == 'workspace.permission.repair':
            from .workspace_permission import repair_workspace
            did = p['diagnostic_id']
            record = self.diagnostics.get(did)
            if not record or record[0] != cid or p.get('confirmed') is not True:
                raise ValueError('需要确认当前项目的目录授权请求')
            if cid in self.tasks or ctx.permission_preset != 'workspace-write':
                raise ValueError('请在原回合结束后使用 workspace-write 重试')
            _, failed_turn, call_id, owner, native_ref = record
            current = self.orchestrator(ctx)
            if current.execution is not owner.execution or native_ref != ctx.engine_session:
                raise ValueError('原执行会话已切换，无法重放该调用，目录权限未更改')
            if not owner.has_workspace_retry(ctx, failed_turn, call_id):
                raise ValueError('原工具调用已无待重试记录，目录权限未更改')
            self.repairing.add(cid)
            try:
                await repair_workspace(ctx.project.cwd)
                del self.diagnostics[did]
                self.start_task(ctx, None, owner.retry_workspace_tool, failed_turn, call_id)
            finally:
                self.repairing.remove(cid)
            return {'status':'repaired'}
        engine = self.orchestrator(ctx)
        if method == 'execution.followup':
            turn_id, text = p['turn_id'], p['text']
            if not turn_id or turn_id != ctx.active_turn_id or cid not in self.tasks:
                raise ValueError('请选择正在执行的回合排队追发')
            if not text.strip():
                raise ValueError('追发需要非空消息')
            if turn_id in self.tasks[cid] or ctx._queued_source == turn_id:
                message = '每个执行回合只可排队一条追发'
                await self.emit(ctx, 'execution.followup.failed', {
                    'source_turn_id': turn_id, 'code': 'FollowupAlreadyQueued', 'message': message,
                })
                raise ValueError(message)
            self.start_task(ctx, turn_id, engine.followup, turn_id, text, history=self.history(ctx))
        elif method == 'execution.steer':
            await engine.steer(ctx,p['turn_id'],p['text'])
        elif method == 'execution.cancel':
            await engine.cancel(ctx,p['turn_id'])
        elif method == 'execution.permission':
            state = await engine.set_permission(ctx,p['preset'])
            await self.emit(ctx, 'permission.changed', asdict(state))
            return {'preset':state.preset}
        elif method == 'approval.resolve':
            await engine.resolve_approval(ctx,p['approval_id'],p['outcome'])
        else:
            raise ValueError('未知 Sidecar 方法')
        return {'accepted':True}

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
            await asyncio.gather(sender,return_exceptions=True)
        return ws

    async def run(self):
        app = web.Application()
        app.router.add_get('/events',self.websocket)
        self.runner = web.AppRunner(app,access_log=None,shutdown_timeout=1)
        await self.runner.setup()
        site = web.TCPSite(self.runner,'127.0.0.1',0)
        await site.start()
        self.port = self.runner.addresses[0][1]
        try:
            while line := await asyncio.to_thread(sys.stdin.buffer.readline):
                rid = None
                try:
                    r = json.loads(line)
                    rid = r['id']
                    if r['method'] == 'app.shutdown':
                        self.output({'id':rid,'result':{'status':'closing'}})
                        break
                    result = await self.dispatch(r['method'],r.get('params',{}))
                    self.output({'id':rid,'result':result})
                except Exception as exc:
                    message = str(exc)
                    if isinstance(exc, DshProcessError):
                        message = '\n'.join((message, f'returncode={exc.returncode}', *exc.stderr))
                    self.output({'id':rid,'error':{'code':type(exc).__name__,'message':self.connections.redact_error(message)}})
        finally:
            if self.voice:
                await self.voice.aclose()
            tasks = [task for group in self.tasks.values() for task in group.values()]
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)
            if self.engine:
                await self.engine.aclose()
            await self.connections.aclose()
            await self.runner.cleanup()
            self.store.close()


def main():
    state = Path(os.environ.get('PHAINON_APP_DATA') or Path(os.environ['LOCALAPPDATA'])/'PhainonAgent')
    state.mkdir(parents=True,exist_ok=True)
    def output(message):
        sys.stdout.buffer.write((encode(message)+'\n').encode())
        sys.stdout.buffer.flush()
    try:
        with FileLock(state / '.sidecar.lock', timeout=0):
            asyncio.run(Sidecar(SQLiteStore(state/'phainon.sqlite3'),output,state/'library').run())
    except Timeout as exc:
        raise SystemExit('该数据目录已有运行中的 Phainon Sidecar。') from exc


if __name__ == '__main__':
    main()
