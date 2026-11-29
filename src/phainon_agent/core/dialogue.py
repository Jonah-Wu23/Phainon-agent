from collections.abc import AsyncIterator, Sequence
from typing import Annotated, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

DialogueRole = Literal['user', 'assistant', 'system']
DialogueMessage = tuple[DialogueRole, str]



class SystemTail(str):
    """保留现场指令和角色后置指令的分界，供订阅适配使用。"""

    def __new__(cls, instruction: str, phi: str):
        value = super().__new__(cls, '\n\n'.join((instruction, phi)))
        value.instruction = instruction
        value.phi = phi
        return value


class EmbodimentCue(BaseModel):
    model_config = ConfigDict(frozen=True)
    emotion: Literal['neutral', 'happy', 'gentle', 'focused', 'surprised', 'sad', 'worried']
    motion_tag: str | None = None
    gaze_target: Literal['user', 'desk', 'assistant', 'away'] = 'user'


class DelegationDraft(BaseModel):
    model_config = ConfigDict(frozen=True)
    summary: str = Field(min_length=1)


MemoryScope = Literal['character', 'project', 'global']


class MemoryDraft(BaseModel):
    model_config = ConfigDict(frozen=True)
    scope: MemoryScope
    key: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class TurnControls(BaseModel):
    model_config = ConfigDict(frozen=True, hide_input_in_errors=True)
    embodiment: EmbodimentCue = EmbodimentCue(emotion='neutral')
    delegation: DelegationDraft | None = None
    memories: tuple[MemoryDraft, ...] = Field(default=(), max_length=8)


class CharacterTurn(TurnControls):
    speech: str = Field(min_length=1)


class DialogueModel(Protocol):
    def stream_reply(
        self, messages: Sequence[DialogueMessage], *, structured: bool = False,
    ) -> AsyncIterator[str]: ...

    async def aclose(self) -> None: ...
