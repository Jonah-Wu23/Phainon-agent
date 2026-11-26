from collections.abc import AsyncIterator, Sequence
from typing import Annotated, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

DialogueRole = Literal['user', 'assistant', 'system']
DialogueMessage = tuple[DialogueRole, str]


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
    model_config = ConfigDict(extra='forbid', frozen=True)
    speech: str = Field(min_length=1)
    embodiment: EmbodimentCue
    delegation: DelegationDraft | None
    memories: tuple[MemoryDraft, ...] = Field(default=(), max_length=8)


class DialogueModel(Protocol):
    def stream_reply(self, messages: Sequence[DialogueMessage]) -> AsyncIterator[str | CharacterTurn]: ...

    async def aclose(self) -> None: ...
