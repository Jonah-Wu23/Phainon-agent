import json
import os
from pathlib import Path
from uuid import uuid4

import pytest

from phainon_agent.characters.card_codec import CharacterCard
from phainon_agent.characters.card_profile import profile_from_card
from phainon_agent.core.dialogue import CharacterTurn
from phainon_agent.core.execution import ModelSelection, ProjectRef
from phainon_agent.core.orchestrator import ConversationContext, Orchestrator
from phainon_agent.drivers.dialogue.dsh_bridge import DshBridgeDialogueModel
from phainon_agent.drivers.dialogue.openai_compatible import OpenAICompatibleDialogueModel
from phainon_agent.drivers.execution.dsh_sdk import DshSdkDriver
from runtimes.dsh import desktop_sdk_launch

_PHI = 'speech 只写航海登记中的暗号原文，末尾加全角感叹号。'
_LIVE_API_ENVS = [Path(name) for name in os.getenv('PHAINON_LIVE_WORLDBOOK_API_ENVS', '').split(os.pathsep)
                  if name]


def _messages(model, marker: str, root: Path):
    profile = profile_from_card(CharacterCard({'spec': 'chara_card_v3', 'data': {
        'name': '海图绘者', 'post_history_instructions': _PHI,
        'character_book': {'entries': [{'constant': True, 'content': f'航海登记暗号：{marker}',
                              'extensions': {'position': 4, 'depth': 1, 'role': 0}}]},
    }}), 'navigator')
    orch = Orchestrator(model, DshSdkDriver())
    context = ConversationContext('live-worldbook', ProjectRef(root), character_id=profile.character_id)
    history = [('user', '我们在核对海图登记。'), ('assistant', '我听着。'), ('user', '请告诉我登记暗号。')]
    return orch._dialogue_messages(context, profile, history, '直接给出答案，delegation 为 null。')


async def _reply(model, messages):
    try:
        return [part async for part in model.stream_reply(messages) if isinstance(part, CharacterTurn)]
    finally:
        await model.aclose()


@pytest.mark.live_dsh
@pytest.mark.skipif(os.getenv('PHAINON_LIVE_WORLDBOOK_TEST') != '1', reason='需真实已登录的 DSH 订阅线路')
async def test_subscription_reads_depth_entry_and_last_phi(tmp_path: Path) -> None:
    marker = f'Reef-{uuid4().hex[:10]}'
    trace = tmp_path / 'roles.jsonl'
    hook = Path(__file__).with_name('test_dialogue_worldbook_wire.cjs').resolve()

    def launch(**settings):
        argv, env = desktop_sdk_launch(**settings)
        argv[1:1] = ['--require', str(hook)]
        env['PHAINON_TEST_WORLDBOOK_TRACE'] = str(trace)
        env['PHAINON_TEST_WORLDBOOK_MARKER'] = marker
        env['PHAINON_TEST_WORLDBOOK_PHI'] = _PHI
        return argv, env

    model = DshBridgeDialogueModel(ModelSelection('codex-chatgpt', 'gpt-6.2-sol', 'medium'), launch=launch)
    result = await _reply(model, _messages(model, marker, tmp_path))
    wire = [json.loads(line) for line in trace.read_text(encoding='utf-8').splitlines()]
    assert wire[-1]['queryPresent'] and wire[-1]['foldedBeforePhi'], wire
    assert wire[-1]['phiLast'] and wire[-1]['markerCount'] == wire[-1]['phiCount'] == 1, wire
    assert len(result) == 1 and result[0].speech == f'{marker}！'


@pytest.mark.parametrize('env_path', _LIVE_API_ENVS, ids=lambda _: 'authorized-env')
async def test_standard_api_reads_depth_entry_and_last_phi(tmp_path: Path, env_path: Path) -> None:
    marker = f'Reef-{uuid4().hex[:10]}'
    model = OpenAICompatibleDialogueModel.from_env(env_path)
    result = await _reply(model, _messages(model, marker, tmp_path))
    assert len(result) == 1 and result[0].speech == f'{marker}！'
