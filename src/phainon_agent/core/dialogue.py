from collections.abc import AsyncIterator, Sequence
from typing import Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field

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


class CharacterTurn(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    speech: str = Field(min_length=1)
    embodiment: EmbodimentCue
    delegation: DelegationDraft | None


class DialogueModel(Protocol):
    def stream_reply(self, messages: Sequence[DialogueMessage]) -> AsyncIterator[str | CharacterTurn]: ...

    async def aclose(self) -> None: ...
