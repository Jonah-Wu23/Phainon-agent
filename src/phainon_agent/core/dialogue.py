from collections.abc import AsyncIterator, Sequence
from typing import Annotated, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

DialogueRole = Literal['user', 'assistant', 'system']
DialogueMessage = tuple[DialogueRole, str]


class AssistantReply(str):
    """世界书按台词匹配，模型重放使用同次回复的结构化内容。"""

    def __new__(cls, speech: str, dialogue_json: str):
        value = super().__new__(cls, speech)
        value.dialogue_json = dialogue_json
        return value


class SystemTail(str):
    """保留现场指令和角色后置指令的分界，供订阅适配使用。"""

    def __new__(cls, instruction: str, phi: str):
        value = super().__new__(cls, '\n\n'.join((instruction, phi)))
        value.instruction = instruction
        value.phi = phi
        return value


class EmbodimentCue(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    emotion: Literal['neutral', 'happy', 'gentle', 'focused', 'surprised', 'sad', 'worried']
    motion_tag: str | None = None
    gaze_target: Literal['user', 'desk', 'assistant', 'away'] = 'user'


class DelegationDraft(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    summary: str = Field(min_length=1)


MemoryScope = Literal['character', 'project', 'global']


class MemoryDraft(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    scope: MemoryScope
    key: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class CharacterTurn(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True, hide_input_in_errors=True)
    speech: str = Field(min_length=1)
    embodiment: EmbodimentCue
    delegation: DelegationDraft | None
    memories: tuple[MemoryDraft, ...] = Field(default=(), max_length=8)


class DialogueModel(Protocol):
    def stream_reply(self, messages: Sequence[DialogueMessage]) -> AsyncIterator[str | CharacterTurn]: ...

    async def aclose(self) -> None: ...
