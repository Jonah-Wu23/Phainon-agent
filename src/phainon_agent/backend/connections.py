import asyncio
import json
import subprocess
from contextlib import aclosing, closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

from phainon_agent.backend.connections_dsh import (
    DshLaunch, execution_driver, execution_launch, probe_runtime, selection,
)
from phainon_agent.backend.connections_http import list_standard_models, standard_dialogue
from phainon_agent.backend.library import DshModel, list_dsh_models
from phainon_agent.backend.settings import ApplicationSettings, ConnectionProfile
from phainon_agent.core.dialogue import DialogueMessage, DialogueModel
from phainon_agent.core.execution import ProjectRef, TaskRequest
from phainon_agent.drivers.dialogue.dsh_bridge import DshBridgeDialogueModel
from phainon_agent.drivers.execution.dsh_diagnostics import primary_diagnostic, public_stderr
from phainon_agent.drivers.execution.dsh_sdk import DshSdkDriver
from phainon_agent.storage.sqlite import SQLiteStore

_PROBE_MESSAGES: tuple[DialogueMessage, ...] = (
    ('user', 'Reply with OK.'),
)
_TOOL_PROBE = (
    '这是连接自检。请只调用一个只读工具检查当前项目目录，不要修改任何文件；'
    '然后用一句话报告工具结果。'
)
_NOT_TESTED = {'ok': None, 'status': 'not-tested'}
_NOT_REQUIRED = {'ok': None, 'status': 'not-required'}


def _probe_warnings(value: object) -> list[dict[str, str]]:
    if not isinstance(value, list):
        return []
    rows: list[dict[str, str]] = []
    for item in value:
        if not isinstance(item, dict) or item.get('code') != 'version-unverified':
            continue
        row = {'code': 'version-unverified'}
        for key in ('package', 'verified', 'actual', 'range', 'rangeLabel'):
            field = item.get(key)
            if isinstance(field, str) and len(field) <= 256:
                row[key] = field
        rows.append(row)
    return rows


def _probe_versions(value: object) -> dict[str, str] | None:
    if not isinstance(value, dict):
        return None
    rows = {key: version for key, version in value.items()
            if isinstance(key, str) and isinstance(version, str)
            and len(key) <= 128 and len(version) <= 64}
    return rows or None


def _check(status: str, detail: str = '', *, ok: bool = True) -> dict:
    return {'ok': ok, 'status': status, **({'detail': detail} if detail else {})}


def _failed(status: str, detail: str) -> dict:
    return {'ok': False, 'status': status, 'detail': detail}


@dataclass(frozen=True, slots=True)
class DriverPair:
    dialogue: DialogueModel
    execution: DshSdkDriver


def _subscription(
    profile: ConnectionProfile, launch: DshLaunch, *, execution: bool = False,
) -> DshBridgeDialogueModel:
    route = selection(profile, execution=execution)
    if route is None:
        raise ValueError('请先配置要检测的模型')
    return DshBridgeDialogueModel(route, launch=launch)


class ConnectionService:
    def __init__(self, store: SQLiteStore) -> None:
        self._settings = ApplicationSettings(store)
        self._pair: DriverPair | None = None
        self._dialogue_key: tuple[str, ConnectionProfile] | None = None
        self._execution_key: tuple[str, ConnectionProfile] | None = None
        self._dialogues: dict[int, DialogueModel] = {}
        self._executions: dict[DshSdkDriver, DshLaunch] = {}
        self._profiles: dict[int, ConnectionProfile] = {}
        self._catalogs: dict[tuple[str, str], asyncio.Task[list[DshModel]]] = {}

    @property
    def current_pair(self) -> DriverPair | None:
        return self._pair

    def get_settings(self) -> dict:
        return self._settings.read().public()

    def save_settings(self, patch: dict) -> dict:
        previous = self._settings.read()
        candidate = previous.merged(patch)
        if candidate.dialogue != previous.dialogue or self._pair is not None:
            if candidate.dialogue.channel == 'standard_api':
                standard_dialogue(candidate.dialogue)
            else:
                selection(candidate.dialogue)
        if candidate.execution_key != previous.execution_key or self._pair is not None:
            selection(candidate.execution_key[1], execution=True)
        return self._settings.save(patch).public()

    def execution_route_id(self) -> str:
        return self._settings.execution_route_id()

    async def probe_dsh(self, params: dict) -> dict:
        settings = self._settings.read()
        executable = settings.merged({'dsh_exe': params.get('dsh_exe', settings.dsh_exe)}).dsh_exe
        return await self._probe(executable)

    async def _probe(self, executable: str, profile: ConnectionProfile | None = None) -> dict:
        try:
            raw = await asyncio.to_thread(probe_runtime, executable)
        except FileNotFoundError as exc:
            message = self.redact_error(str(exc), profile)
            if 'desktop profile' in message or 'DSH_HOME' in message:
                stage = 'profile'
            else:
                stage = 'install' if '安装归档' in message else 'executable'
            return {'found': stage != 'executable', 'path': executable, 'stage': stage,
                    'ready': False, 'compatibility': 'unknown',
                    'error': {'code': 'FileNotFoundError', 'message': message}}
        except subprocess.TimeoutExpired:
            return {'found': True, 'path': executable, 'stage': 'process', 'ready': False,
                    'compatibility': 'unknown',
                    'error': {'code': 'TimeoutError',
                              'message': 'DSH 运行时探测超时，未确认版本与 profile 状态。'}}
        except (OSError, ValueError) as exc:
            return {'found': True, 'path': executable, 'stage': 'process', 'ready': False,
                    'compatibility': 'unknown',
                    'error': {'code': type(exc).__name__,
                              'message': self.redact_error(str(exc), profile)}}

        diagnostics = public_stderr(raw['stderr'])
        structured = primary_diagnostic(diagnostics)
        if raw['returncode'] != 0:
            phase = structured.split(' ', 1)[0].removeprefix('phase=') if structured else ''
            stage = {'version-check': 'version', 'profile-init': 'profile',
                     'runtime-boot': 'runtime', 'model-catalog': 'catalog'}.get(phase, 'process')
            message = (f'DSH 运行时未就绪：{structured}' if structured else
                       f'DSH 运行时就绪探测失败（退出码 {raw["returncode"]}）')
            return {'found': True, 'path': raw['path'], 'stage': stage, 'ready': False,
                    'compatibility': 'incompatible' if stage == 'version' else 'unknown',
                    'diagnostics': list(diagnostics),
                    'error': {'code': 'DSH_RUNTIME_NOT_READY',
                              'message': self.redact_error(message, profile)}}
        try:
            payload = json.loads(raw['stdout'].strip() or '')
        except (ValueError, UnicodeError):
            payload = None
        if not isinstance(payload, dict) or not isinstance(payload.get('core'), dict):
            return {'found': True, 'path': raw['path'], 'stage': 'process', 'ready': False,
                    'compatibility': 'unknown', 'diagnostics': list(diagnostics),
                    'error': {'code': 'DSH_PROBE_OUTPUT_INVALID',
                              'message': 'DSH 就绪探测返回了无效结果。'}}
        warnings = _probe_warnings(payload.get('warnings'))
        compatibility = payload.get('compatibility')
        node = payload.get('node')
        details = {'node': node, 'supported': payload.get('supported')} if node else {}
        if compatibility == 'incompatible':
            return {**details, 'found': True, 'path': raw['path'], 'stage': 'version',
                    'version': payload['core'], 'ready': False, 'compatibility': compatibility,
                    'error': {'code': 'DSH_VERSION', 'message': payload['reason']}}
        if warnings:
            compatibility = 'unverified'
        elif compatibility not in ('verified', 'unverified'):
            compatibility = 'unknown'
        return {
            'found': True, 'path': raw['path'], 'stage': 'ready', 'ready': True,
            'compatibility': compatibility,
            **details, 'version': payload['core'],
            'verified': _probe_versions(payload.get('verified')),
            'range': payload.get('range') if isinstance(payload.get('range'), str) else None,
            'rangeLabel': (payload.get('rangeLabel')
                           if isinstance(payload.get('rangeLabel'), str) else None),
            'warnings': warnings,
            'plugin': payload.get('plugin') if isinstance(payload.get('plugin'), dict) else None,
            'diagnostics': list(diagnostics),
        }

    def _draft(self, params: dict) -> tuple[ConnectionProfile, str, str]:
        settings = self._settings.read()
        target = params.get('target', 'dialogue')
        if target not in ('dialogue', 'execution'):
            raise ValueError('请选择角色对话或编程执行绑定')
        binding = 'dialogue' if settings.share_dialogue else target
        patch = params.get('profile', {})
        if not isinstance(patch, dict):
            raise ValueError('连接配置须为对象')
        if 'channel' in params:
            patch = {**patch, 'channel': params['channel']}
        draft = settings.merged({binding: patch, 'dsh_exe': params.get('dsh_exe', settings.dsh_exe)})
        return draft.binding(target), draft.dsh_exe, target

    async def list_models(self, params: dict) -> list[DshModel]:
        profile, executable, _ = self._draft(params)
        with self._protect(profile):
            if profile.channel == 'standard_api':
                values = await list_standard_models(profile)
            else:
                key = (executable, profile.provider)
                job = self._catalogs.get(key)
                if job is None:
                    job = asyncio.create_task(self._read_catalog(*key))
                    self._catalogs[key] = job
                    job.add_done_callback(lambda _: self._catalogs.pop(key))
                values = await asyncio.shield(job)
        return [self._safe_row(row, profile) for row in values]

    @staticmethod
    async def _read_catalog(executable: str, provider: str) -> list[DshModel]:
        launch = DshLaunch(executable)
        launch.catalog_provider = provider
        async with DshSdkDriver(launch=launch) as driver:
            return await list_dsh_models(driver)

    async def test_connection(self, params: dict) -> dict:
        profile, executable, target = self._draft(params)
        check_tools = target == 'execution' and params.get('tools') is True
        checks = {
            'runtime': dict(_NOT_TESTED), 'sdk': dict(_NOT_TESTED),
            'route': dict(_NOT_TESTED), 'text': dict(_NOT_TESTED),
            'tools': dict(_NOT_TESTED),
        }
        with self._protect(profile):
            try:
                if target == 'dialogue' and profile.channel == 'standard_api':
                    checks['runtime'] = _check(
                        'not-required', '标准 HTTP 角色对话不依赖桌面 DSH。')
                    checks['sdk'] = dict(_NOT_REQUIRED)
                    checks['route'] = dict(_NOT_REQUIRED)
                    checks['tools'] = _check('not-applicable', '角色对话不开放执行工具。', ok=None)
                    await _test_reply(standard_dialogue(profile))
                    checks['text'] = _check('ok', '已收到文字回复。')
                else:
                    probe = await self._probe(executable, profile)
                    checks['runtime'] = (
                        _check('ready', '桌面 DSH 版本、profile 与插件状态已读取。')
                        if probe['ready'] else _failed(probe['stage'], probe['error']['message'])
                    )
                    if not probe['ready']:
                        return self._result(profile, checks)
                    if target == 'execution':
                        await self._test_execution(profile, executable, checks, check_tools)
                    else:
                        checks['tools'] = _check('not-applicable', '角色对话不开放执行工具。', ok=None)
                        launch = DshLaunch(executable)
                        with closing(launch):
                            await _test_reply(_subscription(profile, launch))
                        checks['sdk'] = _check('dialogue-bridge', '对话桥已完成一次模型调用。')
                        checks['route'] = _check('ok', '所选订阅线路返回了文字回复。')
                        checks['text'] = _check('ok', '已收到文字回复。')
                    if any(warning.get('package') == '@deepseek-ai/dsh' or profile.channel == 'dsh_subscription'
                           for warning in probe.get('warnings', [])):
                        checks['runtime'] = _check('unverified', '当前版本在兼容范围内，尚未完整验证。')
            except Exception as exc:
                code = getattr(exc, 'code', type(exc).__name__)
                return {**self._result(profile, checks, ok=False),
                        'error': {'code': code,
                                  'message': self.redact_error(str(exc), profile)}}
        return self._result(profile, checks)

    async def _test_execution(
        self, profile: ConnectionProfile, executable: str, checks: dict, check_tools: bool,
    ) -> None:
        model = selection(profile, execution=True)
        if model is None:
            raise ValueError('请先配置要检测的模型')
        launch = execution_launch(executable, profile)
        with closing(launch), TemporaryDirectory(prefix='connection-readonly-') as directory:
            async with execution_driver(profile, launch) as driver:
                ref = await driver.open_session(
                    ProjectRef(Path(directory)), permission_preset='read-only',
                )
                checks['sdk'] = _check('ok', 'DSH SDK 已初始化并打开只读会话。')
                checks['route'] = _check('ok', f'{model.provider}/{model.model} 已通过 initialize 校验。')
                if check_tools:
                    checks['tools'] = await _test_tools(driver, ref)
                else:
                    checks['tools'] = _check(
                        'not-tested',
                        '尚未发起模型调用；如需验证工具回合，请手动运行只读工具检测。',
                        ok=None,
                    )

    def _result(self, profile: ConnectionProfile, checks: dict, *, ok: bool | None = None) -> dict:
        if ok is None:
            relevant = [checks[key] for key in ('runtime', 'sdk', 'route', 'text')]
            if checks['tools']['status'] not in ('not-tested', 'not-applicable', 'not-required'):
                relevant.append(checks['tools'])
            ok = all(check['ok'] is not False for check in relevant)
        return {'ok': bool(ok), 'provider': self.redact_error(profile.provider, profile),
                'model': self.redact_error(profile.model, profile),
                'channel': profile.channel, 'checks': checks}

    def _safe_row(self, row: DshModel, profile: ConnectionProfile) -> DshModel:
        safe: DshModel = {}
        for key, value in row.items():
            if isinstance(value, str):
                safe[key] = self.redact_error(value, profile)
            elif isinstance(value, list):
                safe[key] = [self.redact_error(item, profile) if isinstance(item, str) else item
                             for item in value]
            else:
                safe[key] = value
        return safe

    def drivers(self) -> DriverPair:
        settings = self._settings.read()
        reply = settings.dialogue
        execution_key = settings.execution_key
        _, engine = execution_key
        dialogue_key = (settings.dsh_exe if reply.channel == 'dsh_subscription' else '', reply)
        old = self._pair
        if old is not None and dialogue_key == self._dialogue_key and execution_key == self._execution_key:
            return old

        launch = execution_launch(*execution_key)
        execution = (old.execution if old is not None and execution_key == self._execution_key
                     else execution_driver(engine, launch))
        if old is not None and dialogue_key == self._dialogue_key:
            dialogue = old.dialogue
        elif reply.channel == 'standard_api':
            dialogue = standard_dialogue(reply)
        else:
            dialogue = _subscription(reply, DshLaunch(settings.dsh_exe))
        self._dialogues[id(dialogue)] = dialogue
        if execution not in self._executions:
            self._executions[execution] = launch
        self._profiles.update({id(dialogue): reply, id(execution): engine})
        self._pair = DriverPair(dialogue, execution)
        self._dialogue_key, self._execution_key = dialogue_key, execution_key
        return self._pair

    def redact_error(self, message: str, profile: ConnectionProfile | None = None) -> str:
        profiles = (*self._profiles.values(), profile) if profile else self._profiles.values()
        secrets = {p.api_key.get_secret_value() for p in profiles} - {''}
        for secret in sorted(secrets, key=len, reverse=True):
            message = message.replace(secret, '[凭据已保护]')
        return message

    @contextmanager
    def _protect(self, profile: ConnectionProfile):
        try:
            yield
        except Exception as exc:
            original = str(exc)
            safe = self.redact_error(original, profile)
            if safe != original:
                raise RuntimeError(f'{type(exc).__name__}: {safe}') from None
            raise

    async def release(self, pair: DriverPair) -> None:
        # 等 Sidecar 确认没有在途回合或控制请求再释放旧连接。
        current = self._pair
        if current and pair.execution is not current.execution:
            launch = self._executions.pop(pair.execution, None)
            if launch is not None:
                with closing(launch):
                    await pair.execution.aclose()
                self._profiles.pop(id(pair.execution), None)
        if current and pair.dialogue is not current.dialogue:
            dialogue = self._dialogues.pop(id(pair.dialogue), None)
            if dialogue is not None:
                await dialogue.aclose()
                self._profiles.pop(id(dialogue), None)

    async def aclose(self) -> None:
        executions, self._executions = self._executions, {}
        dialogues, self._dialogues = self._dialogues, {}
        self._pair = None
        self._profiles.clear()
        try:
            async with asyncio.TaskGroup() as group:
                for driver in (*dialogues.values(), *executions):
                    group.create_task(driver.aclose())
        finally:
            for launch in executions.values():
                launch.close()


async def _test_reply(dialogue: DialogueModel) -> None:
    async with aclosing(dialogue):
        got_reply = False
        async with aclosing(dialogue.stream_reply(_PROBE_MESSAGES)) as stream:
            async for chunk in stream:
                got_reply = bool(chunk.strip()) or got_reply
        if not got_reply:
            raise RuntimeError('检测请求没有收到文字回复')


async def _test_tools(driver: DshSdkDriver, ref) -> dict:
    request = TaskRequest('connection-readonly-probe', 'connection-readonly-probe', _TOOL_PROBE)
    started = False
    completed: bool | None = None
    try:
        async with asyncio.timeout(120):
            async with aclosing(driver.run_turn(ref, request)) as events:
                async for event in events:
                    if event.event_type == 'tool.started':
                        started = True
                    elif event.event_type == 'tool.completed' and started:
                        completed = event.payload.get('ok') is True
                    elif event.event_type == 'approval.requested':
                        return _failed(
                            'approval-required',
                            '工具回合触发了桌面 DSH 原生审批；自检不会自动放行，'
                            '请前往执行界面人工裁决。',
                        )
                    elif event.event_type in ('turn.failed', 'turn.cancelled'):
                        code = event.payload.get('error_code') or event.event_type
                        return _failed(event.event_type, f'工具回合未完成：{code}')
                    elif event.event_type == 'turn.completed':
                        if completed is True:
                            return _check('observed', '已观察到真实工具回合成功完成。')
                        if completed is False:
                            return _failed('tool-failed', '工具回合已执行，但工具返回失败。')
                        return _failed('not-observed', '模型回合结束，但没有观察到工具调用。')
    except TimeoutError:
        return _failed('timeout', '只读工具检测超时，未确认工具回合可用。')
    return _failed('not-observed', '模型回合结束，但没有观察到工具调用。')
