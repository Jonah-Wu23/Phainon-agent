from collections.abc import Sequence

from phainon_agent.core.dialogue import DialogueMessage


def project_deepseek_messages(messages: Sequence[DialogueMessage]) -> list[DialogueMessage]:
    if len(messages) < 2 or messages[0][0] != 'system' or messages[-1][0] != 'system':
        return list(messages)

    head, *history, tail = messages
    # DeepSeek 需要在用户回合后更新完整系统快照；角色上次回话仍留在历史中。
    last_role = next((role for role, _ in reversed(history) if role != 'system'), None)
    if last_role == 'assistant':
        history.append(('user', '请按约定的 JSON 对象格式接着回复。'))
    snapshot = '\n\n'.join((head[1], tail[1]))
    return [head, *history, ('system', snapshot)]
