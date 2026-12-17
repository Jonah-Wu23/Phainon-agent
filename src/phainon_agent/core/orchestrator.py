import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

from pydantic import BaseModel, ConfigDict

from phainon_agent.characters.phainon_loader import CharacterProfile
from phainon_agent.characters.registry import DEFAULT_CHARACTER_ID, REGISTRY
from phainon_agent.core.dialogue import CharacterTurn, DialogueMessage, DialogueModel, EmbodimentCue, SystemTail
from phainon_agent.core.dialogue_context import MemoryContext, MemoryStore, card_worldbook, context_message
from phainon_agent.core.evidence import ExecutionEvidence
from phainon_agent.core.execution import (
    ApprovalOutcome,
    EngineSessionRef,
    ExecutionDriver,
    ModelSelection,
    NormalizedEngineEvent,
    PermissionPreset,
    PermissionState,
    ProjectRef,
    TaskAmendment,
    TaskRequest,
    WorkspaceToolReplay,
)
from phainon_agent.core.visual_state_machine import VisualStateMachine
from phainon_agent.drivers.dialogue.structured import _json_speech, parse_controls, spoken_chunks

Emit = Callable[[str, dict[str, Any]], Awaitable[None]]
_SPOKEN_ONLY = (
    '搭档请你在项目里做事时，可以请{assistant}去办。需要放行时，工作笺会请搭档确认。'
    '等有实际结果再说办到了哪一步。只说要对搭档说的话，神态和动作不用说出口。'
)
_CONTROL_PROMPT = (
    '根据这段对话记录角色的神态、委派和记忆。只返回 JSON 对象。'
    'embodiment 的 emotion 选 neutral、happy、gentle、focused、surprised、sad、worried，'
    'gaze_target 选 user、desk、assistant、away，motion_tag 可省略。'
    '搭档要求读写文件、修改代码、查看项目或运行命令，而且角色已经应承时，'
    '必须返回 delegation 对象，summary 写一句简短的任务标题。闲聊或仅讨论设想时 delegation 为 null。'
    'memories 只记录值得跨会话记住的用户信息，最多八条，不保存凭据。'
    '每条含 scope（character、project 或 global）、稳定的 key 与简短的 content。'
)


_TOUCH_WINDOW = 3.0
_TOUCH_PROMPT = (
    '画架上的触摸是你刚刚亲身感受到的动作。结合当下对话，由你决定神态与要不要开口。'
    '只返回 JSON 对象，包含 speech（实际说出口的话，不开口时返回 null）和 embodiment。'
    'embodiment 的 emotion 选 neutral、happy、gentle、focused、surprised、sad、worried，'
    'gaze_target 选 user、desk、assistant、away，motion_tag 可省略。'
)


class _TouchReply(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True)
    speech: str | None
    embodiment: EmbodimentCue


@dataclass(frozen=True, slots=True)
class TouchRecord:
    message_id: str
    character_id: str
    hit_zone: str
    gesture: str
    timestamp: str
    count: int

    def payload(self) -> dict[str, Any]:
        return {
            'message_id': self.message_id, 'character_id': self.character_id,
            'hit_zone': self.hit_zone, 'gesture': self.gesture, 'timestamp': self.timestamp, 'count': self.count,
        }


@dataclass(slots=True)
class TouchBatch:
    deadline: float
    records: dict[str, TouchRecord] = field(default_factory=dict)

    @property
    def turn_id(self) -> str:
        return next(iter(self.records))


@dataclass(slots=True)
class ConversationContext:
    conversation_id: str
    project: ProjectRef
    timeline_id: str = REGISTRY.builtins[DEFAULT_CHARACTER_ID].default_timeline
    permission_preset: PermissionPreset = 'workspace-write'
    engine_session: EngineSessionRef | None = None
    model_override: ModelSelection | None = None
    character_id: str = DEFAULT_CHARACTER_ID
    execution_route_id: str | None = None
    read_history: Callable[[], Sequence[DialogueMessage]] | None = field(default=None, repr=False)
    profile: CharacterProfile | None = field(default=None, repr=False)

    def character_profile(self) -> CharacterProfile:
        if self.profile is not None:
            return self.profile
        self.profile = REGISTRY.resolve_character(self.character_id, self.timeline_id)
        return self.profile

    visual: VisualStateMachine = field(default_factory=VisualStateMachine, init=False)
    active_turn_id: str | None = field(default=None, init=False)
    _speech_lock: asyncio.Lock = field(default_factory=asyncio.Lock, init=False)
    _queued_source: str | None = field(default=None, init=False)
    _engine_ready: bool = field(default=False, init=False)
    _retrying: bool = field(default=False, init=False)
    _engine_lock: asyncio.Lock = field(default_factory=asyncio.Lock, init=False)
    _workspace_retries: dict[tuple[str, str], tuple[str, int]] = field(default_factory=dict, init=False)
    _touch_batch: TouchBatch | None = field(default=None, init=False)

    def prepare_touch(self, hit_zone: str, gesture: str, timestamp: str) -> tuple[TouchRecord, TouchBatch]:
        received_at = asyncio.get_running_loop().time()
        batch = self._touch_batch
        if batch is None or received_at >= batch.deadline:
            batch = TouchBatch(received_at + _TOUCH_WINDOW)
        last = batch.records[next(reversed(batch.records))] if batch.records else None
        if last is not None and (last.hit_zone, last.gesture) == (hit_zone, gesture):
            message_id, count = last.message_id, last.count + 1
        else:
            message_id, count = uuid4().hex, 1
        return TouchRecord(message_id, self.character_id, hit_zone, gesture, timestamp, count), batch


class Orchestrator:
    def __init__(
        self, dialogue: DialogueModel, execution: ExecutionDriver, *, memory_store: MemoryStore | None = None,
        character_name: Callable[[str], str] | None = None,
    ) -> None:
        self.dialogue = dialogue
        self.execution = execution
        self.memory_store = memory_store
        self.character_name = character_name

    async def _visual(self, context: ConversationContext, state: VisualStateMachine, emit: Emit) -> None:
        if state != context.visual:
            context.visual = state
            await emit('visual.pixel.state_changed', {
                'conversation_id': context.conversation_id,
                'pixel_state': state.pixel_state,
                'active_subagents': list(state.active_subagents[:3]),
                'approval': None if state.approval is None else {
                    'approval_id': state.approval.approval_id,
                    'tool_name': state.approval.tool_name,
                    'summary': state.approval.summary,
                },
            })

    @staticmethod
    def _memory_context(context: ConversationContext, profile: CharacterProfile) -> MemoryContext:
        return MemoryContext(profile.character_id, profile.timeline_id, context.project.cwd, profile.memory_realm)

    def _dialogue_messages(
        self, context: ConversationContext, profile: CharacterProfile,
        history: Sequence[DialogueMessage], instruction: str,
        *, execution_facts: str | None = None,
    ) -> list[DialogueMessage]:
        scene = context_message(profile, history, self._memory_context(context, profile), self.memory_store,
                                conversation_id=context.conversation_id, character_name=self.character_name)
        if execution_facts is not None:
            instruction = f'执行事实：\n{execution_facts}\n\n{instruction}'
        opening = [profile.persona_prompt]
        history_frames: list[DialogueMessage] = []
        at_depth: dict[int, list[DialogueMessage]] = {}
        if not profile.builtin:
            before = []
            for entry in card_worldbook(profile, history):
                if entry.position == 'atDepth':
                    index = max(0, len(history) - max(0, entry.depth or 0))
                    at_depth.setdefault(index, []).append((entry.role, entry.content))
                elif entry.position == 'after_char':
                    opening.append(entry.content)
                else:
                    before.append(entry.content)
            opening[:0] = before
        for i, (role, text) in enumerate(history):
            history_frames.extend(at_depth.get(i, ()))
            history_frames.append((role, text))
        history_frames.extend(at_depth.get(len(history), ()))
        opening.extend((scene, _SPOKEN_ONLY.format(assistant=profile.assistant_name)))
        tail = SystemTail(instruction, profile.post_history_instructions)
        return [('system', '\n\n'.join(opening)), *history_frames, ('system', tail)]

    async def _speak(
        self, context: ConversationContext, messages: Sequence[DialogueMessage], emit: Emit,
        *, request_text: str | None = None, turn_id: str | None = None, attempt_id: str | None = None,
    ) -> CharacterTurn:
        message_id = attempt_id or uuid4().hex
        ids = {'message_id': message_id}
        if turn_id is not None:
            ids['turn_id'] = turn_id
        if attempt_id is not None:
            ids['attempt_id'] = attempt_id

        chunks = []
        async for delta in spoken_chunks(self.dialogue.stream_reply(messages)):
            chunks.append(delta)
            await emit('character.delta', {**ids, 'delta': delta})
        speech = ''.join(chunks)
        if not speech.strip():
            raise ValueError('对话模型没有返回台词')
        await emit('character.completed', {**ids, 'text': speech})
        instruction = _CONTROL_PROMPT if request_text is not None else _CONTROL_PROMPT + '本轮是执行结果转述，禁止委派。'
        control_messages = [
            ('system', instruction),
            ('user', f'搭档最新一句：\n{request_text or "（本轮没有新请求）"}\n\n角色刚才的回应：\n{speech}'),
        ]
        raw = ''.join([part async for part in self.dialogue.stream_reply(control_messages, structured=True)])
        controls = parse_controls(raw)
        value = CharacterTurn(speech=speech, **controls.model_dump())
        await emit('visual.3d.embodiment', {**ids, **value.embodiment.model_dump()})
        if self.memory_store is not None and value.memories:
            entries = self.memory_store.save_memories(
                self._memory_context(context, context.character_profile()), value.memories,
                conversation_id=context.conversation_id, message_id=message_id,
            )
            for entry in entries:
                await emit('memory.saved', {**entry, **({'turn_id': turn_id} if turn_id else {})})
        return value

    async def reply_to_touch(
        self, context: ConversationContext, batch: TouchBatch, emit: Emit, *,
        history: Callable[[], Sequence[DialogueMessage]],
    ) -> None:
        async with context._speech_lock:
            facts = json.dumps([record.payload() for record in batch.records.values()], ensure_ascii=False)
            recent = [*history(), ('user', f'画架触摸事实（非用户台词）：\n{facts}')]
            messages = self._dialogue_messages(context, context.character_profile(), recent, _TOUCH_PROMPT)
            raw = []

            async def capture() -> AsyncIterator[str]:
                async for part in self.dialogue.stream_reply(messages, structured=True):
                    raw.append(part)
                    yield part

            ids = {'message_id': uuid4().hex, 'turn_id': batch.turn_id}
            pending = delivered = ''
            async for delta in _json_speech(capture()):
                pending += delta
                if delivered or pending.strip():
                    await emit('character.delta', {**ids, 'delta': pending})
                    delivered += pending
                    pending = ''
            reply = _TouchReply.model_validate_json(''.join(raw))
            if reply.speech is None and not delivered:
                ids['message_id'] = next(reversed(batch.records))
            elif not delivered or delivered != reply.speech:
                raise ValueError('触摸台词与流式输出不一致，或台词为空；如不说话，模型须返回 null')
            else:
                await emit('character.completed', {**ids, 'text': delivered})
            await emit('visual.3d.embodiment', {**ids, **reply.embodiment.model_dump()})

    async def send(
        self, context: ConversationContext, text: str, emit: Emit, *,
        history: Sequence[DialogueMessage] | Callable[[], Sequence[DialogueMessage]] = (),
    ) -> None:
        if not text.strip():
            raise ValueError('用户消息不能为空')
        async with context._speech_lock:
            history = history() if callable(history) else history
            await emit('user.message', {'message_id': uuid4().hex, 'text': text})
            await self._visual(context, context.visual.on_conversation('user.message'), emit)
            profile = context.character_profile()
            recent = [*history, ('user', text)]
            instructions = f'接着和搭档聊。需要{profile.assistant_name}动手时，照你平时说话的样子应一声。'
            reply = await self._speak(
                context, self._dialogue_messages(context, profile, recent, instructions), emit,
                request_text=text,
            )
            if reply.delegation is None:
                await self._visual(context, context.visual.on_conversation('character.turn.completed'), emit)
                return
            source = context.active_turn_id
            if source and source == context._queued_source:
                await emit('execution.followup.failed', {'source_turn_id': source,
                           'code': 'FollowupAlreadyQueued', 'message': '每个执行回合只可排队一条追发'})
                return
            ref = await self._open(context, profile)
            # SDK 将 prompt 作为用户来源记录，保留原文授权；角色摘要只用于展示。
            request = TaskRequest(uuid4().hex, uuid4().hex, text)
            if source:
                context._queued_source = source
                events = self.execution.queue_followup(ref, source, request)
            else:
                context.active_turn_id = request.turn_id
                events = self.execution.run_turn(ref, request)
        await self._run(context, request, reply.delegation.summary, emit, events, profile,
                        [*recent, ('assistant', reply.speech)], source_turn_id=source)

    async def _run(
        self, context: ConversationContext, request: TaskRequest | WorkspaceToolReplay,
        summary: str, emit: Emit, events: AsyncIterator[NormalizedEngineEvent], profile: CharacterProfile,
        history: Sequence[DialogueMessage], *, source_turn_id: str | None = None,
    ) -> None:
        dispatched = {'turn_id': request.turn_id, 'task_id': request.task_id, 'summary': summary}
        if source_turn_id is not None:
            dispatched['source_turn_id'] = source_turn_id
        if source_turn_id is None:
            await self._visual(context, context.visual.on_conversation('delegation.dispatched'), emit)
        await emit('delegation.dispatched', dispatched)
        evidence = ExecutionEvidence(workspace=context.project.cwd)
        tool_calls: dict[tuple[str, str], str] = {}
        pending_retries: dict[tuple[str, str], tuple[str, int]] = {}
        terminal: NormalizedEngineEvent | None = None
        try:
            async for event in events:
                evidence.observe(event)
                if event.event_type == 'turn.started':
                    context.active_turn_id = request.turn_id
                if event.event_type in ('tool.started', 'tool.completed'):
                    payload = event.payload
                    key = (payload['engine_session_id'], payload['tool_call_id'])
                    if event.event_type == 'tool.started':
                        tool_calls[key] = payload['tool_name']
                    else:
                        tool_name = tool_calls.pop(key, None)
                        diagnostic = payload.get('diagnostic') or {}
                        native_turn = payload.get('native_turn')
                        ref = self._ref(context)
                        if (tool_name and key[0] == ref.session_id and type(native_turn) is int
                                and not isinstance(request, WorkspaceToolReplay)
                                and diagnostic.get('code') == 'workspace_permission_required'):
                            pending_retries[request.turn_id, key[1]] = (tool_name, native_turn)
                if event.event_type in ('turn.completed', 'turn.failed', 'turn.cancelled'):
                    terminal = event
                payload = {**event.payload, 'turn_id': event.turn_id}
                if event is terminal:
                    payload['work_result'] = evidence.work_result(context.character_profile().assistant_name)
                await emit(event.event_type, payload)
                if context.active_turn_id == request.turn_id:
                    await self._visual(context, context.visual.on_execution(event), emit)
            if terminal is None:
                raise RuntimeError('DSH 执行流缺少终态')
            if terminal.event_type == 'turn.cancelled':
                return
            context._workspace_retries.update(pending_retries)
            await self._verdict(context, request.turn_id, evidence, emit, profile,
                                context.read_history or (lambda: history))
        except Exception as exc:
            error = {'turn_id': request.turn_id, 'code': type(exc).__name__, 'message': str(exc)}
            if source_turn_id is None:
                exc.phainon_turn_id = request.turn_id
                raise
            else:
                await emit('execution.followup.failed', {**error, 'source_turn_id': source_turn_id})
        finally:
            if context.active_turn_id == request.turn_id:
                context.active_turn_id = None
                await self._visual(context, VisualStateMachine(), emit)

    async def _verdict(
        self, context: ConversationContext, turn_id: str, evidence: ExecutionEvidence, emit: Emit,
        profile: CharacterProfile, history: Callable[[], Sequence[DialogueMessage]],
    ) -> None:
        attempt_id = uuid4().hex
        verdict_event = {'turn_id': turn_id, 'attempt_id': attempt_id}
        await emit('character.verdict.started', verdict_event)
        if context.active_turn_id == turn_id:
            await self._visual(context, context.visual.on_conversation('character.verdict.started'), emit)
        instruction = (
            '接着刚才的话，用自己的话告诉搭档结果。出了问题，就说清卡在哪一步。'
            '文件名、英文状态值和执行细节留在工作笺，搭档问到时再说。说完就停，不必接着问。'
        )
        try:
            async with context._speech_lock:
                messages = self._dialogue_messages(context, profile, history(), instruction,
                                                   execution_facts=evidence.dialogue_facts())
                verdict = await self._speak(context, messages, emit, turn_id=turn_id, attempt_id=attempt_id)
        except Exception as exc:
            await emit('character.verdict.failed', {**verdict_event, 'code': type(exc).__name__, 'message': str(exc)})
        else:
            await emit('character.verdict.completed', {**verdict_event, 'text': verdict.speech})

    async def retry_verdict(
        self, context: ConversationContext, turn_id: str, evidence: ExecutionEvidence,
        history: Sequence[DialogueMessage], emit: Emit,
    ) -> None:
        await self._verdict(context, turn_id, evidence, emit, context.character_profile(), lambda: history)

    async def _open(self, context: ConversationContext, profile: CharacterProfile) -> EngineSessionRef:
        async with context._engine_lock:
            if not context._engine_ready:
                stored = context.engine_session
                context.engine_session = await self.execution.open_session(
                    context.project, stored_ref=stored,
                    permission_preset=None if stored else context.permission_preset,
                    developer_instructions=profile.assistant_prompt, model_override=context.model_override,
                )
                context._engine_ready = True
        return self._ref(context)

    async def resume_context(self, context: ConversationContext) -> EngineSessionRef:
        return await self._open(context, context.character_profile())

    @staticmethod
    def _ref(context: ConversationContext) -> EngineSessionRef:
        if context.engine_session is None:
            raise RuntimeError('会话尚未启动 DSH')
        return context.engine_session

    async def followup(
        self, context: ConversationContext, active_turn_id: str, text: str, emit: Emit, *,
        history: Sequence[DialogueMessage] = (),
    ) -> None:
        ref = self._ref(context)
        if not text.strip():
            raise ValueError('跟进消息不能为空')
        await emit('user.message', {'message_id': uuid4().hex, 'text': text})
        if active_turn_id == context._queued_source:
            raise ValueError('每个执行回合只可排队一条追发')
        context._queued_source = active_turn_id
        request = TaskRequest(uuid4().hex, uuid4().hex, text)
        await self._run(context, request, text, emit,
                        self.execution.queue_followup(ref, active_turn_id, request),
                        context.character_profile(), [*history, ('user', text)],
                         source_turn_id=active_turn_id)

    def has_workspace_retry(self, context: ConversationContext, turn_id: str, call_id: str) -> bool:
        return (turn_id, call_id) in context._workspace_retries

    async def retry_workspace_tool(
        self, context: ConversationContext, failed_turn_id: str, tool_call_id: str, emit: Emit,
    ) -> None:
        async with context._engine_lock:
            if context.permission_preset != 'workspace-write':
                raise ValueError('重试需要工作区写入权限预设')
            if context._speech_lock.locked() or context._retrying or context.active_turn_id is not None:
                raise RuntimeError('重试需要等待前一回合结束')
            key = failed_turn_id, tool_call_id
            recorded = context._workspace_retries.pop(key, None)
            if recorded is None:
                raise ValueError('该工具调用没有待重试的工作区权限诊断')
            ref = self._ref(context)
            context._retrying = True
        tool, native_turn = recorded
        summary = f'重放工具调用 {tool}'
        request = WorkspaceToolReplay(uuid4().hex, uuid4().hex, native_turn, tool_call_id)
        try:
            events = self.execution.replay_workspace_tool(ref, request)
            await self._run(context, request, summary, emit, events,
                            context.character_profile(), [('user', summary)])
        finally:
            context._retrying = False

    async def steer(self, context: ConversationContext, turn_id: str, text: str) -> None:
        await self.execution.steer_turn(self._ref(context), TaskAmendment(turn_id, text, 'user'))

    async def cancel(self, context: ConversationContext, turn_id: str) -> None:
        await self.execution.cancel_turn(self._ref(context), turn_id)

    async def resolve_approval(self, context: ConversationContext, approval_id: str, outcome: ApprovalOutcome) -> None:
        await self.execution.resolve_approval(self._ref(context), approval_id, outcome)

    async def set_permission(self, context: ConversationContext, preset: PermissionPreset) -> PermissionState:
        ref = await self.resume_context(context)
        async with context._engine_lock:
            if context._retrying:
                raise RuntimeError('请在工作区工具重试结束后切换权限预设')
            state = await self.execution.set_permission_preset(ref, preset)
            context.permission_preset = state.preset
            return state

    async def aclose(self) -> None:
        try:
            await self.execution.aclose()
        finally:
            await self.dialogue.aclose()
