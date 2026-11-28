import asyncio
import os
from pathlib import Path

import pytest

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.core.dialogue import AssistantReply, CharacterTurn
from phainon_agent.storage.sqlite import SQLiteStore


@pytest.mark.live_dsh
@pytest.mark.skipif(os.getenv('PHAINON_LIVE_ACCOUNT_VERDICT') != '1', reason='需要已登录的桌面账户')
@pytest.mark.parametrize('scenario', ['database', 'desktop_shared'])
async def test_completed_work_has_character_verdict(tmp_path: Path, scenario: str):
    events = []
    with SQLiteStore(tmp_path / 'account.sqlite3') as store:
        sidecar = Sidecar(store, events.append, tmp_path / 'library')
        sidecar.connections.save_settings({'share_dialogue': True, 'dialogue': {
            'channel': 'dsh_subscription', 'provider': 'deepseek-account', 'model': 'deepseek-flash',
        }})
        project = tmp_path if scenario == 'database' else Path(__file__).resolve().parents[2]
        request = ('请让古代机械实际列出这个目录的文件，再告诉我数据库叫什么。' if scenario == 'database'
                   else '请让古代机械只读列出 desktop/src/shared 目录，然后告诉我里面有哪些文件。')
        cid = sidecar.open({'project_path': str(project)})['conversation_id']
        expected = 'account.sqlite3' if scenario == 'database' else 'protocol.ts'
        try:
            await sidecar.enqueue(sidecar.contexts[cid], request)
            await asyncio.wait_for(asyncio.gather(*sidecar.tasks[cid].values()), 240)
            dispatched = sum(e['event'] == 'delegation.dispatched' for e in events)
            verdicts_started = sum(e['event'] == 'character.verdict.started' for e in events)
            completed = {e['payload']['turn_id'] for e in events if e['event'] == 'turn.completed'}
            verdicts = {e['payload']['turn_id']: e['payload']['text'] for e in events
                        if e['event'] == 'character.verdict.completed'}
            if not completed or completed != verdicts.keys():
                failures = [e['payload'] for e in events if e['event'].endswith('.failed')]
                codes = [p.get('code') for p in failures]
                for failure in failures:
                    if failure.get('code') == 'ValidationError':
                        if 'input_value=' in failure['message']:
                            pytest.fail('裁决诊断暴露了原始模型输入', pytrace=False)
                        if failure.get('turn_id') not in completed:
                            pytest.fail('裁决诊断缺少对应的执行回合', pytrace=False)
                pytest.fail(f'委派 {dispatched}，执行完成 {len(completed)}，'
                            f'启动裁决 {verdicts_started}，裁决完成 {len(verdicts)}，错误类型 {codes}', pytrace=False)
            replies = [text for role, text in sidecar.history(sidecar.contexts[cid]) if role == 'assistant']
            if len(replies) != 2 or not all(isinstance(reply, AssistantReply) for reply in replies):
                pytest.fail('对话历史缺少实际生成的结构化角色回合', pytrace=False)
            first, verdict = (CharacterTurn.model_validate_json(reply.dialogue_json) for reply in replies)
            if first.delegation is None or verdict.delegation is not None:
                pytest.fail('历史中的委派与裁决结构不匹配', pytrace=False)
            if any(not text.strip() for text in verdicts.values()):
                pytest.fail('角色裁决缺少非空台词', pytrace=False)
            results = (e['payload']['result'] for e in events if e['event'] == 'tool.completed'
                       and e['payload']['turn_id'] in completed and e['payload']['ok'] is True
                       and e['payload']['exit_code'] in (None, 0))
            if not any(expected in block['text'] for result in results for block in result if block['type'] == 'text'):
                pytest.fail(f'真实工具输出没有列出 {expected}', pytrace=False)
            if not all(expected in text for text in verdicts.values()):
                pytest.fail(f'角色裁决没有报告工具列出的 {expected}', pytrace=False)
        finally:
            await sidecar.connections.aclose()
