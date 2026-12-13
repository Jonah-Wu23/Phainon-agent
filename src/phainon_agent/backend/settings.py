import json
import os
from typing import Literal
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, uuid4, uuid5

from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError, field_validator

from phainon_agent.backend.windows_credentials import protect_key, recover_key
from phainon_agent.drivers.dialogue.dsh_bridge import dialogue_settings
from phainon_agent.drivers.dialogue.openai_compatible import OpenAICompatibleDialogueModel
from phainon_agent.storage.sqlite import SQLiteStore

Channel = Literal['standard_api', 'dsh_subscription']
Target = Literal['dialogue', 'execution']
STANDARD_URLS = {
    'deepseek': 'https://api.deepseek.com/v1',
    'openai': 'https://api.openai.com/v1',
    'anthropic': 'https://api.anthropic.com/v1',
    'gemini': 'https://generativelanguage.googleapis.com/v1beta/openai',
    'openrouter': 'https://openrouter.ai/api/v1',
    'ollama': 'http://127.0.0.1:11434/v1',
}
_PROFILE_ID = 'application.connections'
_ROUTE_VERSION = '_execution_route_id'
_KEY_REF = '_api_key_ref'
_CLEANUP_PENDING = '_credential_cleanup_pending'
_TARGETS = ('dialogue', 'execution')


class _SettingsModel(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, frozen=True, hide_input_in_errors=True)


class ConnectionProfile(_SettingsModel):
    channel: Channel = 'standard_api'
    provider: str = ''
    model: str = ''
    base_url: str = ''
    api_key: SecretStr = SecretStr('')
    reasoning_effort: str | None = None

    @field_validator('provider', 'model', 'reasoning_effort', 'base_url')
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None

    @field_validator('base_url')
    @classmethod
    def _validate_url(cls, value: str) -> str:
        if not value:
            return value
        url = urlsplit(value)
        if (url.scheme not in ('http', 'https') or not url.hostname or url.username is not None
                or url.password is not None or url.query or url.fragment or url.port == 0):
            raise ValueError('地址须为不带凭据、查询参数或片段的 HTTP(S) URL')
        return value.rstrip('/')

    @field_validator('api_key')
    @classmethod
    def _validate_key(cls, value: SecretStr) -> SecretStr:
        key = value.get_secret_value()
        if key and (not key.isascii() or any(not ('!' <= ch <= '~') for ch in key)):
            raise ValueError('API 密钥不能包含空白或控制字符')
        return value

    @property
    def endpoint(self) -> str:
        return self.base_url or STANDARD_URLS.get(self.provider, '')

    @property
    def origin(self) -> tuple[str, str, int] | None:
        if not self.endpoint:
            return None
        url = urlsplit(self.endpoint)
        return url.scheme, url.hostname or '', url.port or (443 if url.scheme == 'https' else 80)

    def public(self) -> dict:
        return {
            **self.model_dump(exclude={'api_key'}),
            'api_key_set': bool(self.api_key.get_secret_value()),
        }


class ConnectionSettings(_SettingsModel):
    dsh_exe: str = ''
    share_dialogue: bool = False
    dialogue: ConnectionProfile = Field(default_factory=ConnectionProfile)
    execution: ConnectionProfile = Field(default_factory=ConnectionProfile)

    @field_validator('dsh_exe')
    @classmethod
    def _strip_path(cls, value: str) -> str:
        return value.strip()

    def binding(self, target: Target) -> ConnectionProfile:
        return self.dialogue if target == 'dialogue' or self.share_dialogue else self.execution

    @property
    def execution_key(self) -> tuple[str, ConnectionProfile]:
        return self.dsh_exe, self.binding('execution')

    def merged(self, patch: dict) -> 'ConnectionSettings':
        if not isinstance(patch, dict):
            raise ValueError('连接设置须为对象')
        data = {**self.model_dump(), **patch}
        inherited = {}
        for target in ('dialogue', 'execution'):
            if not isinstance(incoming := patch.get(target), dict):
                continue
            previous = getattr(self, target)
            channel = incoming.get('channel', previous.channel)
            current = previous.model_dump(exclude={'api_key'}) if channel == previous.channel else {}
            data[target] = {**current, **incoming}
            if channel == 'dsh_subscription':
                data[target].pop('api_key', None)
                data[target].pop('base_url', None)
            elif channel == previous.channel and 'api_key' not in incoming and previous.api_key:
                inherited[target] = previous
        settings = _validate(data)
        retained = {}
        for target, previous in inherited.items():
            profile = getattr(settings, target)
            if profile.provider == previous.provider and profile.origin and profile.origin == previous.origin:
                retained[target] = profile.model_copy(update={'api_key': previous.api_key})
        return settings.model_copy(update=retained)

    def public(self) -> dict:
        return {
            'dsh_exe': self.dsh_exe, 'share_dialogue': self.share_dialogue,
            'dialogue': self.dialogue.public(), 'execution': self.execution.public(),
        }


def _validate(data: dict) -> ConnectionSettings:
    try:
        return ConnectionSettings.model_validate(data)
    except ValidationError as exc:
        # 只回传固定字段名和错误类型，避免验证错误回显提交内容。
        fields = {'dialogue', 'execution', 'channel', 'provider', 'model', 'reasoning_effort',
                  'base_url', 'api_key', 'dsh_exe', 'share_dialogue'}
        first = exc.errors(include_input=False, include_context=False, include_url=False)[0]
        location = '.'.join(part if part in fields else '未知字段' for part in first['loc'])
        raise ValueError(f'连接设置无效：{location} ({first["type"]})') from None


def _initial_settings() -> ConnectionSettings:
    config = dialogue_settings()
    if (backend := config['BACKEND']) == 'dsh_subscription':
        dialogue = ConnectionProfile(channel=backend, provider=config['DSH_PROVIDER'],
                                     model=config['DSH_MODEL'],
                                     reasoning_effort=config['DSH_REASONING_EFFORT'] or None)
    elif backend in ('', 'standard_api'):
        try:
            url, key, model = OpenAICompatibleDialogueModel._load_settings(None)
        except ValueError:
            url, key, model = '', '', ''
        provider = next((name for name, endpoint in STANDARD_URLS.items()
                         if endpoint == url.rstrip('/')), '')
        dialogue = ConnectionProfile(provider=provider, model=model, base_url=url, api_key=key)
    else:
        raise ValueError('未知角色对话线路，请选择 standard_api 或 dsh_subscription')
    provider = os.environ.get('PHAINON_EXECUTION_PROVIDER') or ''
    model = os.environ.get('PHAINON_EXECUTION_MODEL') or ''
    execution = ConnectionProfile(channel='dsh_subscription' if provider or model else 'standard_api',
                                  provider=provider, model=model)
    return ConnectionSettings(dialogue=dialogue, execution=execution)


def _initial_route_id(settings: ConnectionSettings) -> str:
    executable, profile = settings.execution_key
    public_route = json.dumps([executable, profile.model_dump(exclude={'api_key'})], sort_keys=True)
    return uuid5(NAMESPACE_URL, f'phainon:execution:{public_route}').hex


class ApplicationSettings:
    def __init__(self, store: SQLiteStore) -> None:
        self._store = store

    def _persist(self, settings: ConnectionSettings, version: str, *, cleanup: bool = False) -> None:
        stored = settings.model_dump(exclude={target: {'api_key'} for target in _TARGETS})
        stored[_ROUTE_VERSION] = version
        if cleanup:
            stored[_CLEANUP_PENDING] = True
        credentials = {}
        for target in _TARGETS:
            key = getattr(settings, target).api_key.get_secret_value()
            if key:
                reference = uuid4().hex
                credentials[reference] = protect_key(key, f'{target}:{reference}')
                stored[target][_KEY_REF] = reference
        self._store.save_connection_profile(_PROFILE_ID, stored, credentials)

    def _snapshot(self) -> tuple[ConnectionSettings, str]:
        snapshot = self._store.get_connection_profile(_PROFILE_ID)
        if snapshot is None:
            settings = _initial_settings()
            return settings, _initial_route_id(settings)
        stored, credentials = snapshot
        pending = stored.get(_CLEANUP_PENDING, False)
        version = stored.get(_ROUTE_VERSION)
        config = {key: value for key, value in stored.items() if key not in (_ROUTE_VERSION, _CLEANUP_PENDING)}
        legacy = False
        for target in _TARGETS:
            if not isinstance(fields := config.get(target), dict):
                continue
            fields = dict(fields)
            config[target] = fields
            if (reference := fields.pop(_KEY_REF, None)) is not None:
                if not isinstance(reference, str) or reference not in credentials or 'api_key' in fields:
                    raise ValueError('本地连接密钥引用无效')
                fields['api_key'] = recover_key(credentials[reference], f'{target}:{reference}')
            elif 'api_key' in fields:
                legacy = True
        settings = _validate(config)
        version = version or _initial_route_id(settings)
        if legacy:
            self._persist(settings, version, cleanup=True)
        if legacy or pending:
            # 先提交加密记录，再压缩旧页；中断后的下次读取继续清理。
            self._store.clean_legacy_connection_pages(_PROFILE_ID, _CLEANUP_PENDING)
        return settings, version

    def read(self) -> ConnectionSettings:
        return self._snapshot()[0]

    def execution_route_id(self) -> str:
        return self._snapshot()[1]

    def save(self, patch: dict) -> ConnectionSettings:
        previous, version = self._snapshot()
        settings = previous.merged(patch)
        if settings.binding('execution') != previous.binding('execution'):
            version = uuid4().hex
        self._persist(settings, version)
        return settings
