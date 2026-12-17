import asyncio
import json
import os
import sys
from dataclasses import asdict
from pathlib import Path
from uuid import uuid4

from filelock import FileLock, Timeout

from phainon_agent.backend.connections import ConnectionService
from phainon_agent.backend.desktop_preferences import DesktopPreferenceStore
from phainon_agent.backend.sidecar_events import SidecarEvents, encode
from phainon_agent.backend.sidecar_rpc import dispatch
from phainon_agent.backend.sidecar_tasks import SidecarTasks
from phainon_agent.core.evidence import ExecutionEvidence
from phainon_agent.core.execution import EngineSessionRef, ModelSelection, NormalizedEngineEvent, ProjectRef
from phainon_agent.core.orchestrator import ConversationContext, Orchestrator
from phainon_agent.drivers.execution.dsh_sdk import DshProcessError
from phainon_agent.storage.sqlite import SQLiteStore
from phainon_agent.voice.contracts import voice_diagnostic


class Sidecar:
    def __init__(self, store, output, library_path):
        self.library_path = library_path
        from .library import CharacterLibrary
        self.library = CharacterLibrary(library_path.parent / 'characters', legacy_root=library_path)
        self.store = store
        self.output = output
        self.events = SidecarEvents(store, output)
        self.contexts = {}
        self.diagnostics = {}
        self.connections = ConnectionService(store)
        self.desktop_preferences = DesktopPreferenceStore(store, bundled_root=self.library.bundled_root)
        self.engines = {}
        self.route_pending = False
        self.route_lock = asyncio.Lock()
        self.repairing = set()
        self.updating = False
        self.engine = None
        self.voice = None
        self.remote = None
        self.turn_tasks = SidecarTasks(self.emit, self.redact_error, self.refresh_route)

    def redact_error(self, message: str) -> str:
        return self.desktop_preferences.redact_error(self.connections.redact_error(message))

    @property
    def tasks(self):
        return self.turn_tasks.active

    def require_running(self):
        if self.updating:
            raise ValueError('白厄即将重启安装更新，请稍后重试。')

    def installation_blocker(self):
        if self.tasks:
            return '还有对话、执行或审批未结束，请完成后再安装。'
        if self.repairing:
            return '正在修复项目权限，请等待修复结束。'
        if self.voice and self.voice.busy:
            return '请先结束录音、自动聆听或播放，再安装更新。'
        if self.remote and self.remote.active_requests:
            return '正在处理远程请求，请稍后安装。'
        return None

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
        replaced_driver = previous is not None and previous.execution is not pair.execution
        incompatible_driver = ctx.engine_session is not None and ctx.engine_session.driver_id != pair.execution.driver_id
        if changed_route or replaced_driver or incompatible_driver:
            ctx._engine_ready = False
        if changed_route or incompatible_driver:
            ctx.engine_session = None
            ctx.model_override = None
        if ctx.execution_route_id != route_id or incompatible_driver:
            ctx.execution_route_id = route_id
            self.save(ctx)
        engine = Orchestrator(pair.dialogue, pair.execution, memory_store=self.store,
                              character_name=self.library.character_name)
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
        return {**self.store.get_conversation(cid), 'event_stream_id': self.events.stream_id,
                'messages': self.store.list_messages(cid)}

    async def delete_conversation(self, cid):
        if cid in self.tasks or cid in self.repairing or (self.voice and self.voice.using_conversation(cid)):
            raise ValueError('请等当前对话的执行、权限修复或语音活动结束后再删除。')
        if not self.store.delete_conversation(cid):
            raise ValueError('这段对话已不存在。')
        self.contexts.pop(cid, None)
        self.engines.pop(cid, None)
        self.diagnostics = {key: value for key, value in self.diagnostics.items() if value[0] != cid}
        if self.voice:
            self.voice.forget_conversation(cid)
        if self.remote:
            await self.remote.remove_conversation(cid)
        return {'deleted': True}

    async def emit(self, ctx, event, payload):
        cid = ctx.conversation_id
        payload = {**payload, 'conversation_id': cid}
        if event == 'voice.failed':
            payload = {key: (self.redact_error(value) if key in ('message', 'code', 'request_id') else value)
                       for key, value in payload.items()}
        elif event in ('execution.followup.failed', 'conversation.failed', 'character.verdict.failed') and 'message' in payload:
            payload['message'] = self.redact_error(payload['message'])
        frame = self.events.persist(cid, event, payload)
        if frame is None:
            return
        if event in ('delegation.dispatched', 'permission.changed'):
            self.save(ctx)
        self.events.publish(frame)
        if event == 'turn.cancelled':
            self.diagnostics = {key: value for key, value in self.diagnostics.items()
                                if value[:2] != (cid, payload['turn_id'])}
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

    async def enqueue(self, ctx, text, *, guard=None):
        cid = ctx.conversation_id
        if cid in self.repairing:
            raise ValueError('正在为原工具调用修复权限')
        await self.refresh_route()
        if guard is not None:
            guard()
        self.require_running()
        slot = ('message', uuid4().hex) if cid in self.tasks else None
        self.turn_tasks.start(ctx, slot, self.orchestrator(ctx).send, text, history=lambda: self.history(ctx))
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
        terminal = next((frame for frame in task_frames if frame['event'] in ('turn.completed', 'turn.failed')), None)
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
            if frame['event'] in ('tool.started', 'tool.output', 'tool.completed', 'turn.completed', 'turn.failed'):
                evidence.observe(NormalizedEngineEvent(frame['event'], turn_id, frame['payload']))
        cutoff = sum(frame['event'] in ('user.message', 'character.completed')
                     and frame['storage_cursor'] < attempts[0]['storage_cursor'] for frame in frames)
        history = self.history(ctx)[:cutoff]
        if self.engine is not None:
            engine = self.engine
        else:
            pair = self.connections.drivers()
            # 复用对话线路，保留原执行会话绑定，不打开运行时会话。
            engine = Orchestrator(pair.dialogue, pair.execution, memory_store=self.store)
        self.turn_tasks.start(ctx, ('verdict', turn_id), engine.retry_verdict, turn_id, evidence, history)
        return {'accepted': True}

    async def dispatch(self, method, p):
        return await dispatch(self, method, p)

    def remote_service(self):
        if self.remote is None:
            from .remote import RemoteService
            self.remote = RemoteService(self)
        return self.remote

    def voice_session(self):
        if self.voice is None:
            from .voice_session import VoiceSession
            self.voice = VoiceSession(emit=self.emit, send=self.enqueue, preferences=self.desktop_preferences.read)
        return self.voice

    async def repair_permission(self, ctx, p):
        from .workspace_permission import repair_workspace

        cid = ctx.conversation_id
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
            self.turn_tasks.start(ctx, None, owner.retry_workspace_tool, failed_turn, call_id)
        finally:
            self.repairing.remove(cid)
        return {'status': 'repaired'}

    async def followup(self, ctx, engine, turn_id, text):
        cid = ctx.conversation_id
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
        self.turn_tasks.start(ctx, turn_id, engine.followup, turn_id, text, history=self.history(ctx))

    async def _reply(self, rid, method, params):
        try:
            result = await self.dispatch(method, params)
            self.output({'id': rid, 'result': result})
        except Exception as exc:
            if method == 'settings.voice.preview':
                error = {key: self.redact_error(value)
                         for key, value in voice_diagnostic('preview', exc).items()}
            else:
                message = str(exc)
                if isinstance(exc, DshProcessError):
                    message = '\n'.join((message, f'returncode={exc.returncode}', *exc.stderr))
                error = {'code': type(exc).__name__, 'message': self.redact_error(message)}
            self.output({'id': rid, 'error': error})

    async def run(self):
        try:
            while line := await asyncio.to_thread(sys.stdin.buffer.readline):
                rid = None
                try:
                    r = json.loads(line)
                    rid = r['id']
                    if r['method'] == 'app.update.prepare':
                        reason = self.installation_blocker()
                        if reason:
                            self.output({'id': rid, 'error': {'code': 'UPDATE_BUSY', 'message': reason}})
                            continue
                        self.updating = True
                        self.output({'id': rid, 'result': {'status': 'ready'}})
                        continue
                    if r['method'] == 'app.update.cancel':
                        self.updating = False
                        self.output({'id': rid, 'result': {'status': 'cancelled'}})
                        continue
                    if r['method'] == 'app.shutdown':
                        self.output({'id': rid, 'result': {'status': 'closing'}})
                        break
                    method, params = r['method'], r.get('params', {})
                    await self._reply(rid, method, params)
                except Exception as exc:
                    self.output({'id': rid, 'error': {'code': type(exc).__name__,
                                                      'message': self.redact_error(str(exc))}})
        finally:
            if self.remote:
                await self.remote.close()
            if self.voice:
                await self.voice.aclose()
            await self.turn_tasks.aclose()
            if self.engine:
                await self.engine.aclose()
            await self.connections.aclose()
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
