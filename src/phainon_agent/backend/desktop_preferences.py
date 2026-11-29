import os
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from phainon_agent.storage.sqlite import SQLiteStore


class DesktopPreferences(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, hide_input_in_errors=True)

    gallery_dir: str = ''
    backdrops: dict[Literal['pre34', 'v36_khaslana'], str] = Field(default_factory=dict)
    power_saver: bool = False
    theme: Literal['timeline', 'pre34', 'v36_khaslana'] = 'timeline'
    motion: Literal['system', 'reduce', 'full'] = 'system'
    ptt_key: Literal['off', 'F8', 'F9', 'F10'] = 'off'
    vad_threshold: float = Field(default=0.45, ge=0.15, le=0.85)
    voices: dict[str, SecretStr] = Field(default_factory=dict)

    @field_validator('theme', mode='before')
    @classmethod
    def migrate_theme(cls, value: object) -> object:
        match value:
            case '':
                return 'timeline'
            case 'okhema_daylight':
                return 'pre34'
            case 'dawncloud_night' | 'khaslana_blaze':
                return 'v36_khaslana'
        return value

    @field_validator('backdrops')
    @classmethod
    def relative_backdrops(cls, values):
        if any(any(not part or part.startswith('.') or any(ch in part for ch in '\\:?#')
                   for part in name.split('/')) for name in values.values() if name):
            raise ValueError('背景图片须位于所选图库内')
        return values

    def voice_for(self, character_id: str, timeline_id: str) -> str | None:
        selected = self.voices.get(f'{character_id}:{timeline_id}')
        return selected.get_secret_value() if selected else None

    def public(self) -> dict:
        return {
            **self.model_dump(exclude={'voices'}),
            'voices_set': list(self.voices),
            'voice_provider': 'dashscope',
            'voice_available': (os.getenv('PHAINON_VOICE_BACKEND') or 'dashscope') == 'dashscope',
            'voice_key_set': bool(os.getenv('DASHSCOPE_API_KEY')),
            'default_voice_set': bool(os.getenv('PHAINON_VOICE_ID')),
        }


class DesktopPreferenceStore:
    _id = 'application.desktop'

    def __init__(self, store: SQLiteStore) -> None:
        self._store = store

    def read(self) -> DesktopPreferences:
        return DesktopPreferences.model_validate(self._store.get_driver_profile(self._id) or {})

    def save(self, patch: dict) -> DesktopPreferences:
        if 'voices' in patch:
            raise ValueError('请使用音色设置保存角色音色')
        current = self.read()
        return self._save(DesktopPreferences.model_validate({**current.model_dump(), **patch}))

    def set_voice(self, character_id: str, timeline_id: str, value: str) -> DesktopPreferences:
        current = self.read()
        voices = dict(current.voices)
        key = f'{character_id}:{timeline_id}'
        if value := value.strip():
            voices[key] = SecretStr(value)
        else:
            voices.pop(key, None)
        return self._save(current.model_copy(update={'voices': voices}))

    def _save(self, preferences: DesktopPreferences) -> DesktopPreferences:
        self._store.save_driver_profile(self._id, {
            **preferences.model_dump(exclude={'voices'}),
            'voices': {key: value.get_secret_value() for key, value in preferences.voices.items()},
        })
        return preferences
