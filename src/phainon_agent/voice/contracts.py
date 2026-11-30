from collections.abc import AsyncIterable, AsyncIterator
from dataclasses import dataclass
from typing import Literal, Protocol

INPUT_RATE = 16_000
OUTPUT_RATE = 24_000


@dataclass(frozen=True, slots=True)
class VoiceEvent:
    type: Literal['listening', 'speech_started', 'speech_ended', 'partial', 'final']
    text: str = ''


@dataclass(frozen=True, slots=True)
class AudioChunk:
    pcm: bytes
    sample_rate: int = OUTPUT_RATE
    channels: int = 1


class SpeechProvider(Protocol):
    uses_voice_id: bool

    def transcribe(self, audio: AsyncIterable[bytes]) -> AsyncIterator[VoiceEvent]: ...

    def synthesize(self, text: str, voice_id: str) -> AsyncIterator[AudioChunk]: ...


@dataclass(frozen=True, slots=True)
class CharacterSpeech:
    text: str


class VoicePolicy:
    @staticmethod
    def for_event(event: str, payload: dict) -> CharacterSpeech | None:
        if event != 'character.completed':
            return None
        return CharacterSpeech(payload['text'])

    @staticmethod
    def audible(speech: str) -> bool:
        return any(character.isalnum() for character in speech)
