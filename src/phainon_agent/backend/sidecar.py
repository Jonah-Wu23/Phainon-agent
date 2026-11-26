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

from phainon_agent.core.execution import EngineSessionRef, ModelSelection, ProjectRef
from phainon_agent.core.orchestrator import ConversationContext, Orchestrator
from phainon_agent.drivers.dialogue.openai_compatible import OpenAICompatibleDialogueModel
from phainon_agent.drivers.execution.dsh_sdk import DshSdkDriver
from phainon_agent.storage.sqlite import SQLiteStore


def encode(message):
    return json.dumps(message, ensure_ascii=False, separators=(",", ":"))


class Sidecar:
    def __init__(self, store, output, library_path):
        self.library_path = library_path
        self.library = None
        self.store = store
        self.output = output
        self.stream = uuid4().hex
        self.sequence = 0
        self.contexts = {}
        self.tasks = {}
        self.diagnostics = {}
        self.tickets = set()
        self.listeners = set()
        self.runner = None
        self.port = None
        self.engine = None
        self.voice = None

    def orchestrator(self):
        if self.engine is None:
            route = os.environ.get('PHAINON_EXECUTION_PROVIDER')
            model = os.environ.get('PHAINON_EXECUTION_MODEL')
            if bool(route) != bool(model):
                raise ValueError('请同时配置执行模型的 provider 和 model')
            execution = DshSdkDriver(default_model=ModelSelection(route, model)) if route else DshSdkDriver()
            from phainon_agent.drivers.dialogue.dsh_bridge import dialogue_settings
            backend = dialogue_settings()['BACKEND'] or 'standard_api'
            if backend == 'standard_api':
                dialogue = OpenAICompatibleDialogueModel.from_env()
            elif backend == 'dsh_subscription':
                from phainon_agent.drivers.dialogue.dsh_bridge import DshBridgeDialogueModel
                dialogue = DshBridgeDialogueModel.from_env()
            else:
                raise ValueError('未知角色对话线路，请选择 standard_api 或 dsh_subscription')
            self.engine = Orchestrator(dialogue, execution, memory_store=self.store)
        return self.engine

    def save(self, ctx):
        ref = ctx.engine_session
        self.store.save_conversation(ctx.conversation_id, {
            'conversation_id': ctx.conversation_id, 'project_path': str(ctx.project.cwd),
            'timeline_id': ctx.timeline_id, 'permission_preset': ctx.permission_preset,
            'model_override': asdict(ctx.model_override) if ctx.model_override else None,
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
            timeline = source.get('timeline_id', 'pre34')
            if timeline not in ('pre34', 'v36_khaslana'):
                raise ValueError('未知时间线')
            stored = source.get('engine_session') if saved else None
            ref = EngineSessionRef(stored['driver_id'], stored['session_id'], path,
                                   ModelSelection(**stored['model'])) if stored else None
            ctx = ConversationContext(cid, ProjectRef(path), timeline,
                                      source.get('permission_preset','workspace-write') if saved else 'workspace-write', ref)
            if selection := source.get('model_override'):
                ctx.model_override = ModelSelection(**selection)
            self.contexts[cid] = ctx
            self.save(ctx)
        return {**self.store.get_conversation(cid), 'messages': self.store.list_messages(cid)}

    async def emit(self, ctx, event, payload):
        cid = ctx.conversation_id
        payload = {**payload, 'conversation_id': cid}
        self.sequence += 1
        channel = ('visual' if event.startswith('visual.') else 'voice' if event.startswith('voice.')
                   else 'conversation' if event.startswith(('character.', 'user.', 'conversation.')) else 'execution')
        msg = {'kind':'event', 'stream_id':self.stream, 'sequence':self.sequence, 'channel':channel,
               'event':event, 'timestamp':datetime.now(UTC).isoformat(), 'payload':payload}
        msg['storage_cursor'] = self.store.append_event(cid, msg)
        if event in ('user.message','character.completed'):
            self.store.append_message(cid, {'message_id':payload['message_id'], 'role':
                                      'user' if event == 'user.message' else 'character', 'text':payload['text']})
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
            self.diagnostics[did] = (cid, payload['turn_id'], payload['tool_call_id'])
            await self.emit(ctx, 'workspace.permission.required', {**diagnostic, 'diagnostic_id':did,
                            'turn_id':payload['turn_id'], 'tool_call_id':payload['tool_call_id'],
                            'project_path':str(ctx.project.cwd), 'summary':'Windows 沙箱需要项目目录权限',
                            'detail':'确认后为当前账户补充此项目目录的完全控制权限。'})

    def history(self, ctx):
        return [('assistant' if m['role'] == 'character' else m['role'], m['text'])
                for m in self.store.list_messages(ctx.conversation_id)]

    def start_task(self, ctx, slot, operation, *args, **kwargs):
        cid = ctx.conversation_id
        tasks = self.tasks.setdefault(cid, {})

        async def emit(event, payload):
            await self.emit(ctx, event, payload)

        async def run():
            try:
                await operation(ctx, *args, emit=emit, **kwargs)
            except Exception as exc:
                error = {'code':type(exc).__name__, 'message':str(exc)}
                if slot is None:
                    await emit('conversation.failed', error)
                else:
                    await emit('execution.followup.failed', {**error, 'source_turn_id':slot})
            finally:
                del tasks[slot]
                if not tasks:
                    del self.tasks[cid]

        tasks[slot] = asyncio.create_task(run())

    async def enqueue(self, ctx, text, mode):
        cid = ctx.conversation_id
        if cid in self.tasks:
            raise ValueError('当前对话仍在执行，可使用中途纠偏')
        self.start_task(ctx, None, self.orchestrator().send, text, mode=mode, history=self.history(ctx))
        return {'accepted':True}

    async def dispatch(self, method, p):
        if method == 'conversation.open':
            return self.open(p)
        if method == 'library.models.list':
            from .library import list_dsh_models
            return await list_dsh_models(self.orchestrator().execution)
        if method.startswith('library.cards.') and self.library is None:
            from .library import CharacterLibrary
            self.library = CharacterLibrary(self.library_path)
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
        if method == 'events.list':
            return self.store.list_events(cid,after=p.get('after',0))
        if method == 'conversation.send':
            return await self.enqueue(ctx,p['text'],p.get('mode','chat'))
        if method.startswith('voice.'):
            if self.voice is None:
                from .voice_session import VoiceSession
                self.voice = VoiceSession(emit=self.emit, send=self.enqueue)
            return await self.voice.dispatch(ctx,method,p)
        if method == 'workspace.permission.repair':
            from .workspace_permission import repair_workspace
            did = p['diagnostic_id']
            record = self.diagnostics.get(did)
            if not record or record[0] != cid or p.get('confirmed') is not True:
                raise ValueError('需要确认当前项目的目录授权请求')
            if cid in self.tasks or ctx.permission_preset != 'workspace-write':
                raise ValueError('请在原回合结束后使用 workspace-write 重试')
            if not self.orchestrator().has_workspace_retry(ctx, *record[1:]):
                raise ValueError('原工具调用已无待重试记录，目录权限未更改')
            await repair_workspace(ctx.project.cwd)
            del self.diagnostics[did]
            self.start_task(ctx, None, self.orchestrator().retry_workspace_tool, *record[1:])
            return {'status':'repaired'}
        engine = self.orchestrator()
        if method == 'execution.followup':
            turn_id, text = p['turn_id'], p['text']
            if not turn_id or turn_id != ctx.active_turn_id or cid not in self.tasks:
                raise ValueError('请选择正在执行的回合排队追发')
            if not text.strip() or turn_id in self.tasks[cid]:
                raise ValueError('追发需要非空消息，每个回合只可排队一条')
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
                    self.output({'id':rid,'error':{'code':type(exc).__name__,'message':str(exc)}})
        finally:
            if self.voice:
                await self.voice.aclose()
            tasks = [task for group in self.tasks.values() for task in group.values()]
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)
            if self.engine:
                await self.engine.aclose()
            await self.runner.cleanup()
            self.store.close()


def main():
    state = Path(os.environ.get('PHAINON_APP_DATA') or Path(os.environ['LOCALAPPDATA'])/'PhainonAgent')
    state.mkdir(parents=True,exist_ok=True)
    def output(message):
        sys.stdout.buffer.write((encode(message)+'\n').encode())
        sys.stdout.buffer.flush()
    asyncio.run(Sidecar(SQLiteStore(state/'phainon.sqlite3'),output,state/'library').run())


if __name__ == '__main__':
    main()
