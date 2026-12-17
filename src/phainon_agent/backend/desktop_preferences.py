import os
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import (
    BaseModel, ConfigDict, Field, PrivateAttr, SecretStr, ValidationError, field_validator,
    model_validator,
)

from phainon_agent.backend.windows_credentials import protect_key, recover_key
from phainon_agent.characters.registry import REGISTRY
from phainon_agent.storage.sqlite import SQLiteStore
from phainon_agent.voice.dashscope import parse_dashscope_base_url, resolve_dashscope_endpoint

_PROFILE_ID = 'application.desktop'
_KEY_REF = 'dashscope_api_key'
_KEY_SCOPE = f'{_PROFILE_ID}:{_KEY_REF}'


class DesktopPreferences(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, hide_input_in_errors=True)

    gallery_dir: str = ''
    backdrops: dict[Literal['pre34', 'v36_khaslana'], str] = Field(default_factory=dict)
    power_saver: bool = False
    partner_active_during_work: bool = False
    theme: Literal['timeline', 'pre34', 'v36_khaslana'] = 'timeline'
    motion: Literal['system', 'reduce', 'full'] = 'system'
    ptt_key: Literal['off', 'F8', 'F9', 'F10'] = 'off'
    vad_threshold: float = Field(default=0.45, ge=0.15, le=0.85)
    voice_provider: Literal['dashscope', 'local'] = 'dashscope'
    sensevoice_url: str = 'http://127.0.0.1:50000'
    gpt_sovits_url: str = 'http://127.0.0.1:9880'
    voice_reference_audio: str = ''
    voice_reference_text: str = ''
    voices: dict[str, SecretStr] = Field(default_factory=dict)
    dashscope_base_url: str = ''
    dashscope_api_key: SecretStr | None = Field(default=None, exclude=True, repr=False)
    _bundled_phainon_voice_path: Path | None = PrivateAttr(default=None)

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

    @field_validator('sensevoice_url', 'gpt_sovits_url')
    @classmethod
    def voice_endpoint(cls, value: str) -> str:
        try:
            endpoint = urlsplit(value.strip())
            endpoint.port
            valid = (endpoint.scheme in ('http', 'https') and endpoint.hostname and not endpoint.username
                     and not endpoint.password and not endpoint.query and not endpoint.fragment)
        except ValueError:
            valid = False
        if not valid:
            raise ValueError('语音服务地址需要不带凭据、查询参数或片段的 HTTP(S) URL')
        return value.strip().rstrip('/')

    @field_validator('dashscope_base_url')
    @classmethod
    def dashscope_endpoint(cls, value: str) -> str:
        value = value.strip()
        return parse_dashscope_base_url(value).base_url if value else ''

    @model_validator(mode='after')
    def local_reference(self) -> 'DesktopPreferences':
        if self.voice_provider == 'local' and not self.voice_reference_audio.strip():
            raise ValueError('请填写 GPT-SoVITS 服务能读取的参考音频路径')
        return self

    def voice_for(self, character_id: str, timeline_id: str) -> str | None:
        selected = self.voices.get(f'{character_id}:{timeline_id}')
        return selected.get_secret_value() if selected else None

    def public(self) -> dict:
        bundled_voice = self._bundled_phainon_voice_path
        return {
            **self.model_dump(exclude={'voices'}),
            'voices_set': list(self.voices),
            'voice_available': True,
            'dashscope_api_key_set': bool(self.dashscope_api_key),
            'voice_key_set': bool(self.dashscope_api_key or os.getenv('DASHSCOPE_API_KEY')),
            'voice_base_url_set': bool(self.dashscope_base_url) or _env_endpoint_available(),
            'default_voice_set': bool(os.getenv('PHAINON_VOICE_ID')),
            'bundled_phainon_voice_available': bundled_voice is not None and bundled_voice.is_file(),
        }


def _env_endpoint_available() -> bool:
    try:
        resolve_dashscope_endpoint()
    except ValueError:
        return False
    return True


def _stored_key(credentials: dict[str, bytes]) -> SecretStr | None:
    return SecretStr(recover_key(credentials[_KEY_REF], _KEY_SCOPE)) if _KEY_REF in credentials else None


class DesktopPreferenceStore:
    def __init__(self, store: SQLiteStore, *, bundled_root: Path | None = None) -> None:
        self._store = store
        self.bundled_phainon_voice_path = (
            bundled_root / 'characters/phainon/voice/phainon_concat.wav'
            if bundled_root is not None else None
        )

    def _validate(self, data: dict, key: SecretStr | None) -> DesktopPreferences:
        try:
            preferences = DesktopPreferences.model_validate({**data, _KEY_REF: key})
        except ValidationError as exc:
            # 保留验证类型和提示，避免异常回显提交的字段名或内容。
            errors = exc.errors(include_input=False, include_url=False)
            for error in errors:
                if error['loc']:
                    field = error['loc'][0]
                    error['loc'] = (field if field in DesktopPreferences.model_fields else '未知字段',)
            raise ValidationError.from_exception_data(
                'DesktopPreferences', errors, hide_input=True,
            ) from None
        preferences._bundled_phainon_voice_path = self.bundled_phainon_voice_path
        return preferences

    def _snapshot(self) -> tuple[DesktopPreferences, dict[str, bytes]]:
        data, credentials = self._store.get_connection_profile(_PROFILE_ID) or ({}, {})
        return self._validate(data, _stored_key(credentials)), credentials

    def read(self) -> DesktopPreferences:
        return self._snapshot()[0]

    def save(self, patch: dict) -> DesktopPreferences:
        if 'voices' in patch:
            raise ValueError('请使用音色设置保存角色音色')
        values = dict(patch)
        key = values.pop(_KEY_REF, '')
        clear = values.pop('clear_dashscope_api_key', False)
        if not isinstance(key, str) or not isinstance(clear, bool):
            raise ValueError('语音 API 密钥需要字符串，清除选项需要布尔值')
        current, credentials = self._snapshot()
        key = key.strip()
        api_key = current.dashscope_api_key
        if clear:
            api_key = None
            credentials.pop(_KEY_REF, None)
        elif key:
            api_key = SecretStr(key)
        preferences = self._validate({**current.model_dump(), **values}, api_key)
        if key and not clear:
            credentials[_KEY_REF] = protect_key(key, _KEY_SCOPE)
        return self._save(preferences, credentials)

    def set_voice(
        self, character_id: str, timeline_id: str, value: str, *, apply_both_timelines: bool = False,
    ) -> DesktopPreferences:
        current, credentials = self._snapshot()
        voices = dict(current.voices)
        timelines = (timeline_id,)
        pack = REGISTRY.builtins.get(character_id)
        if apply_both_timelines and pack:
            pack.timeline(timeline_id)
            timelines = tuple(pack.manifest["character"]["timelines"])
        value = value.strip()
        for timeline in timelines:
            binding = f'{character_id}:{timeline}'
            if value:
                voices[binding] = SecretStr(value)
            else:
                voices.pop(binding, None)
        return self._save(current.model_copy(update={'voices': voices}), credentials)

    def _save(
        self, preferences: DesktopPreferences, credentials: dict[str, bytes],
    ) -> DesktopPreferences:
        self._store.save_connection_profile(_PROFILE_ID, {
            **preferences.model_dump(exclude={'voices'}),
            'voices': {name: voice.get_secret_value() for name, voice in preferences.voices.items()},
        }, credentials)
        return preferences

    def redact_error(self, message: str) -> str:
        _, credentials = self._store.get_connection_profile(_PROFILE_ID) or ({}, {})
        stored = _stored_key(credentials)
        secrets = {stored.get_secret_value() if stored else '', os.getenv('DASHSCOPE_API_KEY') or ''}
        for secret in sorted(secrets - {''}, key=len, reverse=True):
            message = message.replace(secret, '[凭据已保护]')
        return message
