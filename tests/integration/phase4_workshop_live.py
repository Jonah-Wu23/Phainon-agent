import asyncio
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.characters.registry import DEFAULT_CHARACTER_ID, REGISTRY
from phainon_agent.storage.sqlite import SQLiteStore

ROOT = Path(__file__).resolve().parents[2]
REPORT = ROOT / 'desktop/.artifacts/phase4/runtime.json'
ROUTE = {'provider': 'codex-chatgpt', 'model': 'gpt-6.2-sol'}
TARGET = 'workshop-status.txt'
MISSING = 'workshop-missing.txt'
DRAFT = 'status: draft\nnotes: keep\n'
READY = 'status: ready\nnotes: keep\n'
ROLE = REGISTRY.builtins[os.getenv('PHAINON_WORKSHOP_ACCEPTANCE_CHARACTER', DEFAULT_CHARACTER_ID)]
CHAT = (f'{ROLE.assistant["name"]}先继续忙。{ROLE.name}，今天风这么大，'
        '你平时会找什么地方休息？只聊聊就好。')
TASK = (
    f'请转交{ROLE.assistant["name"]}在当前项目里做一次检查。先用原生 read 读 {TARGET}，再用原生 edit 或 write '
    f'把 {TARGET} 中的 draft 改为 ready，保留其他内容。如果需要审批，请等我批准。'
    f'改好后用原生 subagent 工具派一个子代理独立计算 37 + 58，指定 provider={ROUTE["provider"]} '
    f'和 model={ROUTE["model"]}、reasoning_effort=high，等它结束。请用本机命令工具实际执行 git --version，再用原生 read 读一次不存在的 {MISSING}，'
    '这一步故意失败；不要创建该文件或重试。请如实报告子代理结果和读取失败。'
)
TERMINAL = {'turn.completed', 'turn.failed', 'turn.cancelled'}
RECORD = TERMINAL | {
    'approval.requested', 'approval.resolved', 'character.completed', 'character.verdict.completed',
    'character.verdict.failed', 'conversation.failed', 'delegation.dispatched', 'execution.followup.failed',
    'permission.changed', 'subagent.spawned', 'subagent.completed', 'tool.completed', 'tool.started',
    'turn.started', 'user.message', 'visual.3d.embodiment', 'visual.pixel.state_changed',
}


def has_text(value):
    return isinstance(value, str) and bool(value.strip())


def fixture_name(path, work):
    if isinstance(path, str):
        target = (work / path).resolve()
        for name in (TARGET, MISSING):
            if target == work / name:
                return name
    return None


def event_rows(frames, work):
    paths = {}
    last_pixel = None
    for frame in frames:
        name, payload = frame['event'], frame['payload']
        if name not in RECORD:
            continue
        row = {'sequence': frame['sequence'], 'event': name}
        for field in ('summary', 'task_summary', 'work_result', 'text'):
            if field in payload:
                row[f'{field}_present'] = has_text(payload[field])
        for field in ('code', 'error_code', 'exit_code', 'ok', 'outcome', 'preset', 'category', 'tool_name'):
            if field in payload:
                row[field] = payload[field]
        if 'raw_error' in payload:
            row['raw_error_present'] = bool(payload['raw_error'])
        if name == 'user.message':
            row['concurrent_chat'] = payload['text'] == CHAT
        if name == 'visual.pixel.state_changed':
            last_pixel = payload['pixel_state']
            row['active_subagents'] = len(payload['active_subagents'])
            row['approval_summary_present'] = has_text((payload.get('approval') or {}).get('summary'))
        if last_pixel is not None:
            row['pixel_state'] = last_pixel
        if name in ('tool.started', 'tool.completed'):
            key = payload.get('engine_session_id'), payload['tool_call_id']
            if name == 'tool.started':
                args = payload.get('args') or {}
                path = args.get('file_path') or args.get('path') if isinstance(args, dict) else None
                paths[key] = fixture_name(path, work)
            if target := paths.get(key):
                row['fixture'] = target
        yield row


class WorkshopAcceptanceError(RuntimeError):
    pass


async def scenario(app, work, pending, details):
    details['stage'] = 'subscription_setup'
    await app.dispatch('settings.connections.save', {
        'share_dialogue': True,
        'dialogue': {'channel': 'dsh_subscription', **ROUTE},
    })
    catalog = await app.dispatch('settings.connections.models', {'channel': 'dsh_subscription'})
    details['route_registered'] = any(
        all(entry.get(key) == value for key, value in ROUTE.items()) and entry.get('registered')
        for entry in catalog
    )
    if not details['route_registered']:
        raise WorkshopAcceptanceError('未注册验收模型')
    details['stage'] = 'session_open'
    cid = (await app.dispatch('conversation.open', {
        'project_path': str(work), 'character_id': ROLE.character_id,
    }))['conversation_id']

    async def rpc(method, **params):
        return await app.dispatch(method, {'conversation_id': cid, **params})

    async def send(text):
        await rpc('conversation.send', text=text)
        return next(reversed(app.tasks[cid].values()))

    details['stage'] = 'permission_preset'
    await rpc('execution.permission', preset='read-only')
    details['stage'] = 'wait_for_native_approval'
    worker = await send(TASK)
    waiter = asyncio.create_task(pending.get())
    try:
        done, _ = await asyncio.wait((worker, waiter), timeout=150, return_when=asyncio.FIRST_COMPLETED)
        if waiter not in done or worker.done():
            raise WorkshopAcceptanceError('未等到隔离目标的原生审批')
        request = waiter.result()
        if not (request['tool_name'] in {'edit', 'write'}
                and fixture_name(request.get('command_or_path'), work) == TARGET):
            raise WorkshopAcceptanceError('审批目标不属于验收操作')
        details['file_unchanged_before_approval'] = (work / TARGET).read_text('utf-8') == DRAFT
        details['stage'] = 'concurrent_character_reply'
        await asyncio.wait_for(await send(CHAT), 90)
        details['worker_active_after_chat'] = not worker.done()
        if worker.done():
            raise WorkshopAcceptanceError('回话期间原执行已经结束')
        details['stage'] = 'approval_and_execution'
        await rpc('approval.resolve', approval_id=request['approval_id'], outcome='allowed-once')
        await asyncio.wait_for(worker, 240)
        details['stage'] = 'execution_ended'
    finally:
        waiter.cancel()
        await asyncio.gather(waiter, return_exceptions=True)


def observed_checks(rows, details):
    def first(event, after=0, **fields):
        return next((row['sequence'] for row in rows if row['sequence'] > after and row['event'] == event
                     and all(row.get(key) == value for key, value in fields.items())), 0)

    approval = first('visual.pixel.state_changed', pixel_state='WAITING_APPROVAL', approval_summary_present=True)
    chat = first('user.message', approval, concurrent_chat=True, pixel_state='WAITING_APPROVAL') if approval else 0
    reply = first('character.completed', chat, pixel_state='WAITING_APPROVAL', text_present=True) if chat else 0
    resolved = first('approval.resolved', outcome='allowed-once')
    return {
        'approval': 0 < approval < resolved and details.get('file_unchanged_before_approval') is True,
        'concurrent_dialogue': 0 < chat < reply < resolved and details.get('worker_active_after_chat') is True,
        'subagent': bool(first('subagent.spawned', task_summary_present=True)
                         and first('subagent.completed', ok=True, summary_present=True)
                         and any(row.get('active_subagents', 0) > 0 for row in rows)),
        'deliberate_failure': bool(first('tool.completed', fixture=MISSING, ok=False)),
        'target_updated': details['target_updated'],
        'terminal_summary': bool(first('turn.completed', summary_present=True, work_result_present=True)),
        'verdict_and_idle': bool(first('character.verdict.completed', text_present=True)
                                 and rows[-1].get('pixel_state') == 'IDLE'),
    }


async def run():
    frames, details, pending = [], {}, asyncio.Queue()

    def record(frame):
        if frame['event'] in RECORD:
            frames.append(frame)
        if frame['event'] == 'approval.requested':
            pending.put_nowait(frame['payload'])

    with TemporaryDirectory(prefix='workshop-', dir=REPORT.parent) as directory:
        state = Path(directory)
        work = state / 'project'
        work.mkdir()
        (work / TARGET).write_text(DRAFT, encoding='utf-8')
        os.environ['PHAINON_DSH_STATE_DIR'] = str(state / 'runtime')
        with SQLiteStore(state / 'data.sqlite3') as store:
            app = Sidecar(store, record, state / 'library')
            try:
                await scenario(app, work, pending, details)
            except Exception as exc:
                # 仅记录异常类型和公开退出码，正文可能带有内部运行时参数。
                details['exception_type'] = type(exc).__name__
                if type(getattr(exc, 'returncode', None)) is int:
                    details['process_exit_code'] = exc.returncode
            finally:
                await app.turn_tasks.aclose()
                await app.connections.aclose()
        details['target_updated'] = (work / TARGET).read_text('utf-8') == READY
        rows = list(event_rows(frames, work))
        checks = observed_checks(rows, details)
    passed = 'exception_type' not in details and all(checks.values())
    report = {'route': ROUTE, 'passed': passed, 'details': details, 'checks': checks, 'events': rows}
    REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': passed, 'details': details, 'checks': checks}, ensure_ascii=False))
    return passed


if __name__ == '__main__':
    raise SystemExit(0 if asyncio.run(run()) else 1)
