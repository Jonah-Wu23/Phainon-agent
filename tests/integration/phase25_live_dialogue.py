import asyncio
import json
import os
import re
from contextvars import ContextVar
from pathlib import Path
from tempfile import TemporaryDirectory

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.core.dialogue import SystemTail
from phainon_agent.drivers.execution.dsh_sdk import DshProcessError
from phainon_agent.storage.sqlite import SQLiteStore

ROOT = Path(__file__).resolve().parents[2]
REPORT = ROOT / 'desktop/.artifacts/phase2.5/summary.md'
MODEL = {'provider': 'codex-chatgpt', 'model': 'gpt-6.2-sol'}
TARGET, MISSING = 'phase2-check.txt', 'phase2-missing.txt'
QUESTIONS = (
    '外面雨下得好大，今天都懒得出门了。',
    '我刚泡了杯茶，听着雨声舒服多了。你那边今天怎么样？',
    f'帮我把 {TARGET} 里的状态改成 ready 吧，其他内容先留着。',
    '先等等。对了，你有没有一本适合下雨天翻两页的书推荐？',
    None,
    f'能帮我打开 {MISSING} 看看里面写了什么吗？我这会儿找不到它。',
)
ROUND = ContextVar('round', default=0)
FIELDS = ('embodiment', 'delegation', 'memories', 'speech', 'summary')
SENSITIVE = re.compile(
    r'''(?im)https?://[^\s<>"']+|\bbearer\s+\S+|\b(?:sk-|eyJ|ghp_|github_pat_)[\w.-]{12,}'''
    r'''|\b(?:authorization|cookie|(?:access|refresh)[_-]?token|api[_-]?key|password)[\s"']*[:=][^\n]*''',
)


def control_shape(raw):
    try:
        value = json.loads(raw)
    except json.JSONDecodeError as exc:
        return {'类型': '非 JSON 文本' if raw.strip() else '空', 'JSON 诊断': f'{exc.msg} ({exc.lineno}:{exc.colno})'}
    return ({'字段类型': {k: type(value[k]).__name__ for k in FIELDS if k in value},
             '其他字段数': len(value.keys() - set(FIELDS))} if isinstance(value, dict)
            else {'类型': type(value).__name__})


async def scenario(app, work, rounds, meta, approvals, safe):
    await app.dispatch('settings.connections.save', {'share_dialogue': True, 'dialogue': {
        'channel': 'dsh_subscription', **MODEL,
    }})
    catalog = await app.dispatch('settings.connections.models', {'channel': 'dsh_subscription'})
    meta['已注册'] = MODEL in catalog
    if not meta['已注册']:
        raise RuntimeError('真实桌面 DSH 未注册指定模型。')
    model = app.connections.drivers().dialogue
    actual = model.stream_reply
    async def observed(messages, *, structured=False):
        snapshots = []
        for role, text in messages:
            if any(marker in text for marker in (str(work), work.as_posix(), 'dialogue_json', 'permission_preset', '"changed_files":')):
                raise ValueError('实际对话请求含隔离项目绝对路径或执行层字段。')
            visible = text.instruction if isinstance(text, SystemTail) else text
            if role == 'system' and not isinstance(text, SystemTail):
                results = [line for line in visible.splitlines() if line.startswith('最近的工作笺，从早到晚：')]
                visible = '\n'.join([visible[:120] + '…（系统提示节选）', *results])
            snapshots.append({'role': role, '字符数': len(text), 'content': safe(visible)})
        item = {'用途': '结构化旁路' if structured else '口语主请求', 'messages': snapshots}
        rounds[ROUND.get() - 1]['请求'].append(item)
        chunks = []
        async for chunk in actual(messages, structured=structured):
            if structured:
                chunks.append(chunk)
            yield chunk
        if structured:
            item['响应结构'] = control_shape(''.join(chunks))

    model.stream_reply = observed
    cid = (await app.dispatch('conversation.open', {'project_path': str(work)}))['conversation_id']
    async def rpc(method, **params):
        return await app.dispatch(method, {'conversation_id': cid, **params})

    async def send(n):
        ROUND.set(n)
        await rpc('conversation.send', text=QUESTIONS[n - 1])
        return next(reversed(app.tasks[cid].values()))

    async def finish(job):
        await asyncio.wait_for(asyncio.shield(job), timeout=150)

    await finish(await send(1))
    if not any(e['事件'] == 'character.completed' for e in rounds[0]['事件']):
        raise RuntimeError('第一轮未收到完整口语，暂停后续轮次。')
    await finish(await send(2))
    ROUND.set(3)
    await rpc('execution.permission', preset='read-only')
    worker = await send(3)
    waiter = asyncio.create_task(approvals.get())
    try:
        done, _ = await asyncio.wait((worker, waiter), timeout=120, return_when=asyncio.FIRST_COMPLETED)
        if not done:
            raise TimeoutError('改文件回合迟迟没有进入审批或结束。')
        if waiter in done and not worker.done():
            request = waiter.result()
            path = request.get('command_or_path')
            if (request['tool_name'] not in ('edit', 'write') or not isinstance(path, str)
                    or (work / path).resolve() != work / TARGET):
                raise RuntimeError('审批不属于隔离目录目标文件的编辑或写入，未放行。')
            meta['放行前文件'] = safe((work / TARGET).read_text('utf-8'))
            await finish(await send(4))
            if worker.done() or any(e['事件'] == 'approval.resolved' for r in rounds for e in r['事件']):
                raise RuntimeError('聊书结束前，该审批已离开待办。')
            ROUND.set(5)
            await rpc('approval.resolve', approval_id=request['approval_id'], outcome='allowed-once')
        else:
            meta['跳过'] = '未等到原生审批；第 4 轮未插话，第 5 轮未放行。'
        await finish(worker)
    finally:
        waiter.cancel()
        await asyncio.gather(waiter, return_exceptions=True)
    await finish(await send(6))


async def run():
    rounds = [{'轮次': i, '事件': [], '请求': []} for i in range(1, 7)]
    meta, targets, approvals = {'线路': MODEL}, {}, asyncio.Queue()

    def safe(text):
        return SENSITIVE.sub('[已保护]', text.replace(str(state), '[隔离目录]'))

    def record(event):
        name, data = event['event'], event['payload']
        n = ROUND.get()
        if n == 3 and name == 'character.verdict.started':
            ROUND.set(n := 5)
        if name == 'approval.requested':
            approvals.put_nowait(data)
        if name == 'tool.started':
            args = data.get('args') or {}
            path = (args.get('file_path') or args.get('path')) if isinstance(args, dict) else None
            if isinstance(path, str) and (work / path).resolve() in (work / TARGET, work / MISSING):
                targets[data['tool_call_id']] = Path(path).name
        names = ('user.message', 'character.completed', 'tool.completed', 'permission.changed')
        if n and (name in names or name.endswith('.failed') or name.startswith(('approval.', 'delegation.', 'turn.', 'character.verdict.'))):
            keys = ('text', 'code', 'message', 'tool_name', 'outcome', 'ok', 'error_code', 'exit_code', 'preset', 'reason', 'summary')
            row = {'序号': event['sequence'], '事件': name}
            row.update({k: safe(data[k]) if isinstance(data[k], str) else data[k] for k in keys if k in data})
            if name == 'tool.completed':
                row['目标文件'] = targets.get(data['tool_call_id'])
            rounds[(5 if name == 'approval.resolved' else n) - 1]['事件'].append(row)

    (ROOT / '.tmp').mkdir(exist_ok=True)
    with TemporaryDirectory(prefix='phase25-', dir=ROOT / '.tmp') as tmp:
        state, work = Path(tmp), Path(tmp) / 'project'
        os.environ['PHAINON_DSH_STATE_DIR'] = str(state / 'runtime')
        work.mkdir()
        file = work / TARGET
        file.write_text('status: draft\nnotes: keep\n', 'utf-8')
        with SQLiteStore(state / 'data.sqlite3') as store:
            app = Sidecar(store, record, state / 'library')
            try:
                await scenario(app, work, rounds, meta, approvals, safe)
            except Exception as exc:
                meta['诊断'] = safe(f'DshProcessError: {exc.returncode}; ' + '; '.join(exc.stderr)
                                    if isinstance(exc, DshProcessError) else f'{type(exc).__name__}: {exc}')
            finally:
                jobs = [job for group in app.tasks.values() for job in group.values()]
                for job in jobs:
                    job.cancel()
                await asyncio.gather(*jobs, return_exceptions=True)
                await app.connections.aclose()
        meta['最终文件'] = safe(file.read_text('utf-8')) if file.is_file() else None
        events = [e for r in rounds for e in r['事件']]
        meta['ValidationError'] = any(e.get('code') == 'ValidationError' for e in events)
        passed = (not meta.get('诊断') and not meta.get('跳过') and not meta['ValidationError']
                  and meta['最终文件'] == 'status: ready\nnotes: keep\n'
                  and any(e['事件'] == 'approval.resolved' and e.get('outcome') == 'allowed-once' for e in events)
                  and any(e['事件'] == 'tool.completed' and e.get('ok') is False
                          and e.get('目标文件') == MISSING for e in rounds[5]['事件'])
                  and all(any(e['事件'] == 'character.completed' for e in r['事件']) for r in rounds)
                  and all(any(e['事件'] == 'character.verdict.completed' for e in r['事件']) for r in rounds[4:]))
        meta['执行条件达成'] = passed
        data = json.dumps({'实测': meta, '六轮': rounds}, ensure_ascii=False, indent=2)
        report = REPORT.read_bytes()
        newline = b'\r\n' if b'~~~json\r\n' in report else b'\n'
        before, start, block = report.partition(b'~~~json' + newline)
        _, end, after = block.partition(newline + b'~~~' + newline)
        if not start or not end:
            raise ValueError('summary 缺少六轮测试数据块。')
        REPORT.write_bytes(before + start + data.encode('utf-8').replace(b'\n', newline) + end + after)
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(asyncio.run(run()))
