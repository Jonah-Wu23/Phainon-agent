import asyncio
from contextlib import aclosing, closing, contextmanager
from dataclasses import dataclass

from phainon_agent.backend.connections_dsh import DshLaunch, execution_driver, execution_launch, selection
from phainon_agent.backend.connections_http import list_standard_models, standard_dialogue
from phainon_agent.backend.library import DshModel, list_dsh_models
from phainon_agent.backend.settings import ApplicationSettings, ConnectionProfile
from phainon_agent.core.dialogue import CharacterTurn, DialogueMessage, DialogueModel
from phainon_agent.drivers.dialogue.dsh_bridge import DshBridgeDialogueModel
from phainon_agent.drivers.execution.dsh_sdk import DshSdkDriver
from phainon_agent.storage.sqlite import SQLiteStore

_PROBE_MESSAGES: tuple[DialogueMessage, ...] = (
    ('system', 'Return one JSON object with speech as a short text, embodiment as '
     '{"emotion":"neutral"}, delegation as null and memories as an empty array.'),
    ('user', 'Reply with OK.'),
)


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

    def probe_dsh(self, params: dict) -> dict:
        settings = self._settings.read()
        executable = settings.merged({'dsh_exe': params.get('dsh_exe', settings.dsh_exe)}).dsh_exe
        try:
            argv, _ = DshLaunch(executable)()
        except FileNotFoundError as exc:
            return {'found': False, 'path': '', 'error': {'code': 'FileNotFoundError',
                    'message': self.redact_error(str(exc))}}
        return {'found': True, 'path': argv[0]}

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
                async with DshSdkDriver(launch=DshLaunch(executable)) as driver:
                    values = await list_dsh_models(driver)
        return [{'provider': self.redact_error(row['provider'], profile),
                 'model': self.redact_error(row['model'], profile)} for row in values]

    async def test_connection(self, params: dict) -> dict:
        profile, executable, target = self._draft(params)
        with self._protect(profile):
            async with asyncio.timeout(40):
                if profile.channel == 'standard_api' and target == 'dialogue':
                    await _test_reply(standard_dialogue(profile))
                else:
                    is_execution = target == 'execution'
                    launch = (execution_launch(executable, profile) if is_execution
                              else DshLaunch(executable))
                    with closing(launch):
                        await _test_reply(_subscription(profile, launch, execution=is_execution))
        return {'ok': True, 'provider': self.redact_error(profile.provider, profile),
                'model': self.redact_error(profile.model, profile)}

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
                got_reply = isinstance(chunk, CharacterTurn) or got_reply
        if not got_reply:
            raise RuntimeError('检测请求未收到完整结构化回复')
