from collections.abc import AsyncIterator

import pytest

from phainon_agent.core.execution import ModelSelection
from phainon_agent.drivers.dialogue.dsh_bridge import DshBridgeDialogueModel, _frame_error
from phainon_agent.drivers.dialogue.openai_compatible import OpenAICompatibleDialogueModel
from phainon_agent.drivers.dialogue.structured import parse_controls, spoken_chunks
from phainon_agent.drivers.execution.dsh_diagnostics import _StderrRing


def test_standard_api_requests_json_only_when_requested() -> None:
    model = OpenAICompatibleDialogueModel(model='role-model')
    messages = [('user', '今天海边风大吗？')]

    plain = model._request_body(messages)
    assert plain == {
        'model': 'role-model',
        'messages': [{'role': 'user', 'content': '今天海边风大吗？'}],
        'stream': True,
    }
    assert model._request_body(messages, structured=True) == {
        **plain,
        'response_format': {'type': 'json_object'},
    }


@pytest.mark.parametrize('wrapper', ['{}', '```json\n{}\n```', '动作记录：{未填写}\n结果如下。'])
def test_controls_extract_json_with_optional_fields(wrapper: str) -> None:
    raw = '{"embodiment":{"emotion":"gentle"},"extra":"ignored"}'
    controls = parse_controls(wrapper.replace('{}', raw) if '{}' in wrapper else wrapper + raw)

    assert controls.embodiment.emotion == 'gentle'
    assert controls.delegation is None
    assert controls.memories == ()


def test_controls_keep_valid_fields_and_log_only_field_and_reason(caplog) -> None:
    controls = parse_controls(
        '说明：{"embodiment":{"emotion":"未公开内容"},'
        '"delegation":{"summary":"检查海图"},"memories":"未公开内容"}'
    )

    assert controls.embodiment.emotion == 'neutral'
    assert controls.delegation.summary == '检查海图'
    assert controls.memories == ()
    assert len(caplog.messages) == 2
    assert 'embodiment' in caplog.text and 'literal_error' in caplog.text
    assert 'memories' in caplog.text and 'tuple_type' in caplog.text
    assert '未公开内容' not in caplog.text


def test_unparseable_controls_return_defaults_without_logging_payload(caplog) -> None:
    controls = parse_controls('未公开内容 ```json\n{"embodiment":\n```')

    assert controls.embodiment.emotion == 'neutral'
    assert controls.delegation is None
    assert controls.memories == ()
    assert 'json_invalid' in caplog.text
    assert '未公开内容' not in caplog.text


@pytest.mark.parametrize(('parts', 'expected'), [
    (('"她说', '3 <', ' 4"。末尾 <'), '"她说3 < 4"。末尾 <'),
    (('<', ' 4 也成立。'), '< 4 也成立。'),
    (('<em', 'bodiment>微笑</embodiment><spe', 'ech>3 <', ' 4。<', '/spe',
      'ech><delegation>唤来古代机械</delegation>'), '3 < 4。'),
    (('说完了。<em', 'bodiment>微笑</embodiment>'), '说完了。'),
    (('```j', 'son\n{"embodiment":{"emotion":"gentle"},"sp', 'eech":"说',
      r'\u4', 'e86。\\', r'"引号\"', '","delegation":{"summary":"检查海图"}}\n```'), '说了。"引号"'),
])
async def test_spoken_chunks_keep_only_speech_across_boundaries(
    parts: tuple[str, ...], expected: str,
) -> None:
    async def stream() -> AsyncIterator[str]:
        for part in parts:
            yield part

    assert ''.join([chunk async for chunk in spoken_chunks(stream())]) == expected


async def test_spoken_chunks_yield_before_terminal_and_preserve_transport_failure() -> None:
    async def stream() -> AsyncIterator[str]:
        yield '<sp'
        yield 'eech>到了<'
        yield '/speech><embodiment>微笑</embodiment>'
        raise RuntimeError('订阅流失败')

    reply = spoken_chunks(stream())
    assert await anext(reply) == '到了'
    with pytest.raises(RuntimeError, match='订阅流失败'):
        await anext(reply)


def test_unregistered_provider_error_is_visible_and_keeps_http_details() -> None:
    error = _frame_error({
        'type': 'error', 'code': 'PROVIDER_UNREGISTERED', 'provider': 'codex-chatgpt',
        'message': '所选对话线路未在桌面 DSH 注册；请确认订阅插件已安装并在桌面端启用。',
    })
    assert '订阅插件' in str(error)
    assert 'HTTP' not in str(error)
    assert 'DSH 订阅对话失败：rate-limited（HTTP 429）' in str(
        _frame_error({'type': 'error', 'code': 'rate-limited', 'status': 429}))


class _EofProcess:
    returncode = 1
    stdout = None

    def __init__(self) -> None:
        self.stdout = _EofStdout()

    async def wait(self) -> int:
        return self.returncode


class _EofStdout:
    async def readline(self) -> bytes:
        return b''


async def test_bridge_eof_reports_exit_code_and_redacted_diagnostic() -> None:
    model = DshBridgeDialogueModel(ModelSelection('codex-chatgpt', 'gpt-5'))
    ring = _StderrRing({})
    for raw in (b'Error: Authorization: Bearer secret', b'PHAINON_DSH_DIAGNOSTIC '
                b'{"phase":"runtime-boot","code":"boot-failed"}'):
        ring._record(raw, len(raw))
    model._ring = ring
    with pytest.raises(RuntimeError, match=r'退出：1，诊断：phase=runtime-boot'):
        await model._frame(_EofProcess())
