import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from urllib.parse import urlsplit

import yaml
from runtimes.dsh import desktop_sdk_launch

from phainon_agent.backend.settings import ConnectionProfile
from phainon_agent.core.execution import ModelSelection
from phainon_agent.drivers.execution.dsh_sdk import DshSdkDriver

_STANDARD_ROUTE = 'phainon-standard-api'
_STANDARD_KEY = 'PHAINON_STANDARD_API_KEY'
_EXECUTABLE = 'DeepSeek Harness.exe'


def selection(profile: ConnectionProfile, *, execution: bool = False) -> ModelSelection | None:
    if execution and profile == ConnectionProfile():
        return None
    if not profile.model or not (profile.provider or (
        profile.channel == 'standard_api' and execution and profile.endpoint
    )):
        raise ValueError('请同时配置供应商与模型')
    provider = (_STANDARD_ROUTE if execution and profile.channel == 'standard_api'
                and profile.endpoint else profile.provider)
    return ModelSelection(provider, profile.model, profile.reasoning_effort or None)


def _overlay(profile: ConnectionProfile) -> tuple[dict, str]:
    endpoint = profile.endpoint
    protocol = 'openai-completions'
    if profile.provider == 'anthropic':
        protocol = 'anthropic-messages'
        endpoint = endpoint.removesuffix('/v1')
    elif profile.provider == 'gemini':
        protocol = 'google-generative-ai'
        endpoint = endpoint.removesuffix('/openai')
    route = {
        'displayName': profile.provider or 'Standard API', 'api': protocol,
        'baseURL': endpoint, 'models': [{'id': profile.model}],
    }
    key = profile.api_key.get_secret_value()
    if not key and urlsplit(endpoint).hostname in ('localhost', '127.0.0.1', '::1'):
        # Ollama 的 OpenAI 兼容接口忽略 Bearer 值；pi-ai 的自定义路由要求非空值。
        key = 'ollama'
    if key:
        route['apiKeyEnv'] = _STANDARD_KEY
    return {'id': 'llm-pi-ai', 'config': {'providers': {_STANDARD_ROUTE: route}}}, key


def _executable_path(executable: str) -> Path | None:
    if not executable:
        return None
    try:
        path = Path(executable).expanduser().resolve(strict=True)
    except FileNotFoundError:
        raise FileNotFoundError('未找到 DSH 可执行文件；请选择桌面版 DeepSeek Harness EXE。') from None
    if path.is_dir():
        path = path / _EXECUTABLE
    if path.suffix.lower() != '.exe' or not path.is_file():
        raise FileNotFoundError('所选路径没有桌面版 DeepSeek Harness EXE')
    return path


class DshLaunch:
    def __init__(self, executable: str, profile: ConnectionProfile | None = None) -> None:
        self._executable = executable
        self._profile = profile
        self._temp: TemporaryDirectory | None = None
        self._patch: Path | None = None
        self._key = ''
        self.catalog_provider = ''

    def __call__(self, *, list_models: bool = False, dialogue: bool = False,
                 probe: bool = False) -> tuple[list[str], dict[str, str]]:
        options = {'list_models': list_models, 'dialogue': dialogue, 'probe': probe}
        if path := _executable_path(self._executable):
            options['executable'] = path
        argv, env = desktop_sdk_launch(**options)
        if list_models and self.catalog_provider:
            env['PHAINON_CATALOG_PROVIDER'] = self.catalog_provider
        if self._profile is not None:
            if self._patch is None:
                patch, self._key = _overlay(self._profile)
                state = Path(env['PHAINON_DSH_STATE_DIR'])
                state.mkdir(parents=True, exist_ok=True)
                self._temp = TemporaryDirectory(prefix='connection-', dir=state)
                self._patch = Path(self._temp.name) / 'cordis.patch.yml'
                self._patch.write_text(yaml.safe_dump([patch], allow_unicode=True), encoding='utf-8')
            if self._key:
                env[_STANDARD_KEY] = self._key
            argv.append(str(self._patch))
        return argv, env

    def close(self) -> None:
        if self._temp is not None:
            self._temp.cleanup()
            self._temp, self._patch = None, None


def probe_runtime(executable: str, *, timeout: float = 30.0) -> dict[str, Any]:
    argv, env = DshLaunch(executable)(probe=True)
    result = subprocess.run(
        argv, env=env, capture_output=True, text=True, encoding='utf-8', errors='replace',
        timeout=timeout, creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
    )
    return {'path': argv[0], 'returncode': result.returncode,
            'stdout': result.stdout, 'stderr': result.stderr}


def execution_launch(executable: str, profile: ConnectionProfile) -> DshLaunch:
    overlay = profile if profile.channel == 'standard_api' and profile.endpoint and profile.model else None
    launch = DshLaunch(executable, overlay)
    launch.catalog_provider = profile.provider
    return launch


def execution_driver(profile: ConnectionProfile, launch: DshLaunch) -> DshSdkDriver:
    model = selection(profile, execution=True)
    return DshSdkDriver(default_model=model, launch=launch) if model else DshSdkDriver(launch=launch)
