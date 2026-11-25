from pydantic_core import from_json

from phainon_agent.core.dialogue import CharacterTurn


class CharacterTurnStream:
    def __init__(self) -> None:
        self._buffer = ''
        self._rendered = ''

    def feed(self, chunk: str) -> str:
        self._buffer += chunk
        try:
            preview = from_json(self._buffer, allow_partial='trailing-strings')
        except ValueError:
            # 流片段可能尚未构成有效 JSON；完整响应由严格模型校验。
            return ''
        speech = preview.get('speech') if isinstance(preview, dict) else None
        if not isinstance(speech, str) or not speech.startswith(self._rendered):
            return ''
        delta = speech[len(self._rendered):]
        self._rendered = speech
        return delta

    def finish(self) -> CharacterTurn:
        result = CharacterTurn.model_validate_json(self._buffer)
        if not result.speech.startswith(self._rendered):
            raise ValueError('角色对话完整台词与流式预览不一致')
        return result
