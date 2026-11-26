import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

from phainon_agent.characters.phainon_loader import PhainonProfile, load_phainon
from phainon_agent.core.dialogue import CharacterTurn, DialogueMessage, DialogueModel
from phainon_agent.core.dialogue_context import MemoryContext, MemoryStore, Mode, context_message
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

Emit = Callable[[str, dict[str, Any]], Awaitable[None]]
_SCHEMA = (
    '输出一个 JSON 对象，字段依次为 speech、embodiment、delegation，可选 memories。'
    'speech 是白厄实际说出的非空字符串。embodiment 是对象：'
    'emotion 取 neutral、happy、gentle、focused、surprised、sad、worried 之一；'
    'motion_tag 为动作名或 null，gaze_target 取 user、desk、assistant、away 之一。'
    'delegation 为 null，或包含非空字符串 summary 的对象（summary 写成一句 10–25 字的简短任务标题，只用于工作台展示，不必展开操作步骤）。'
    'memories 可省略，最多 8 条；是否写入或更新由你决定。只记值得跨会话保留的用户信息，请勿保存密码、令牌、密钥。'
    '每条包含 scope、key 和 content：scope 选 character（当前角色）、project（当前工作区）、'
    'global（同时间线通用）。key 是稳定主题名，不超过 80 字；content 不超过 500 字。'
    '更新旧记忆时保留它原先的 scope 和 key。'
)


@dataclass(slots=True)
class ConversationContext:
    conversation_id: str
    project: ProjectRef
    timeline_id: str = 'pre34'
    permission_preset: PermissionPreset = 'workspace-write'
    engine_session: EngineSessionRef | None = None
    model_override: ModelSelection | None = None
    visual: VisualStateMachine = field(default_factory=VisualStateMachine, init=False)
    active_turn_id: str | None = field(default=None, init=False)
    _sending: bool = field(default=False, init=False)
    _engine_ready: bool = field(default=False, init=False)
    _retrying: bool = field(default=False, init=False)
    _engine_lock: asyncio.Lock = field(default_factory=asyncio.Lock, init=False)
    _workspace_retries: dict[tuple[str, str], tuple[str, int]] = field(default_factory=dict, init=False)


class Orchestrator:
    def __init__(
        self, dialogue: DialogueModel, execution: ExecutionDriver, *, memory_store: MemoryStore | None = None,
    ) -> None:
        self.dialogue = dialogue
        self.execution = execution
        self.memory_store = memory_store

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
    def _memory_context(context: ConversationContext) -> MemoryContext:
        return MemoryContext('phainon', context.timeline_id, context.project.cwd)

    def _dialogue_messages(
        self, context: ConversationContext, profile: PhainonProfile,
        history: Sequence[DialogueMessage], instruction: str, mode: Mode,
        *, execution_result: dict[str, Any] | None = None,
    ) -> list[DialogueMessage]:
        scene = context_message(profile, history, self._memory_context(context), mode,
                                context.permission_preset, self.memory_store)
        # 订阅适配器只保留最后一条后置 system，现场信息与 PHI 必须放在同一帧。
        tail = [instruction, profile.post_history_instructions]
        if execution_result is not None:
            tail.insert(0, '古代机械刚带回的工作记录：\n' + json.dumps(execution_result, ensure_ascii=False))
        return [('system', f'{profile.persona_prompt}\n\n{_SCHEMA}\n\n{scene}'), *history,
                ('system', '\n\n'.join(tail))]

    async def _speak(
        self, context: ConversationContext, messages: Sequence[DialogueMessage], emit: Emit,
        *, allow_delegation: bool = False, turn_id: str | None = None,
    ) -> CharacterTurn:
        message_id = uuid4().hex
        ids = {'message_id': message_id}
        if turn_id is not None:
            ids['turn_id'] = turn_id
        rendered = ''
        async for value in self.dialogue.stream_reply(messages):
            if isinstance(value, str):
                rendered += value
                await emit('character.delta', {**ids, 'delta': value})
                continue
            if not allow_delegation and value.delegation is not None:
                raise ValueError('当前角色回合不允许委派')
            if value.speech != rendered:
                await emit('character.delta', {**ids, 'delta': value.speech[len(rendered):]})
            await emit('character.completed', {**ids, 'text': value.speech,
                                               'embodiment': value.embodiment.model_dump()})
            await emit('visual.3d.embodiment', {**ids, **value.embodiment.model_dump()})
            if self.memory_store is not None and value.memories:
                entries = self.memory_store.save_memories(
                    self._memory_context(context), value.memories,
                    conversation_id=context.conversation_id, message_id=message_id,
                )
                for entry in entries:
                    await emit('memory.saved', {**entry, **({'turn_id': turn_id} if turn_id else {})})
            return value
        raise RuntimeError('角色对话流未返回完整回合')

    async def send(
        self, context: ConversationContext, text: str, emit: Emit, *, mode: Mode = 'chat',
        history: Sequence[DialogueMessage] = (),
    ) -> None:
        if mode not in ('chat', 'collab') or not text.strip():
            raise ValueError('对话需要有效的模式和用户消息')
        if context._sending:
            raise RuntimeError('当前会话正在处理消息；运行中可使用原生跟进、插入或取消')
        context._sending = True
        try:
            await emit('user.message', {'message_id': uuid4().hex, 'text': text})
            await self._visual(context, context.visual.on_conversation('user.message'), emit)
            profile = load_phainon(context.timeline_id)
            recent = [*history, ('user', text)]
            instructions = (
                '和搭档聊着办事。需要古代机械动手时，照你平时说话的样子爽快应一两句，在 delegation.summary 填一句简短的任务标题即可。'
                '不用它动手时就接着聊，delegation 为 null。'
                if mode == 'collab' else '陪伴聊天模式，本轮 delegation 必须为 null。'
            )
            reply = await self._speak(
                context, self._dialogue_messages(context, profile, recent, instructions, mode), emit,
                allow_delegation=mode == 'collab',
            )
            if reply.delegation is None:
                await self._visual(context, context.visual.on_conversation('character.turn.completed'), emit)
                return
            ref = await self._open(context, profile)
            # SDK 将 prompt 作为用户来源记录，保留原文授权；角色摘要只用于展示。
            request = TaskRequest(uuid4().hex, uuid4().hex, text)
            await self._run(context, request, reply.delegation.summary, emit,
                            self.execution.run_turn(ref, request), profile,
                            [*recent, ('assistant', reply.speech)], mode=mode)
        finally:
            context._sending = False

    async def _run(
        self, context: ConversationContext, request: TaskRequest | WorkspaceToolReplay,
        summary: str, emit: Emit, events: AsyncIterator[NormalizedEngineEvent], profile: PhainonProfile,
        history: Sequence[DialogueMessage], *, mode: Mode, source_turn_id: str | None = None,
    ) -> None:
        dispatched = {'turn_id': request.turn_id, 'task_id': request.task_id, 'summary': summary}
        if source_turn_id is not None:
            dispatched['source_turn_id'] = source_turn_id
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
                await emit(event.event_type, {**event.payload, 'turn_id': event.turn_id})
                if context.active_turn_id == request.turn_id:
                    await self._visual(context, context.visual.on_execution(event), emit)
            if terminal is None:
                raise RuntimeError('DSH 执行流缺少终态')
            if terminal.event_type == 'turn.cancelled':
                return
            context._workspace_retries.update(pending_retries)
            await emit('character.verdict.started', {'turn_id': request.turn_id})
            if context.active_turn_id == request.turn_id:
                await self._visual(context, context.visual.on_conversation('character.verdict.started'), emit)
            instruction = ('接着刚才的话，亲口告诉搭档他关心的事：查到了什么，哪处改好了；'
                           '碰了壁就直说卡在哪里，已经做到哪一步。说眼前的事，不念字段、回执或退出码，也不加核验声明。'
                           '本轮 delegation 为 null。')
            messages = self._dialogue_messages(context, profile, history, instruction, mode,
                                               execution_result=evidence.as_dict())
            verdict = await self._speak(context, messages, emit, turn_id=request.turn_id)
            await emit('character.verdict.completed', {'turn_id': request.turn_id, 'text': verdict.speech})
        finally:
            if context.active_turn_id == request.turn_id:
                context.active_turn_id = None
                await self._visual(context, VisualStateMachine(), emit)

    async def _open(self, context: ConversationContext, profile: PhainonProfile) -> EngineSessionRef:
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
        return await self._open(context, load_phainon(context.timeline_id))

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
        request = TaskRequest(uuid4().hex, uuid4().hex, text)
        await self._run(context, request, text, emit,
                        self.execution.queue_followup(ref, active_turn_id, request),
                        load_phainon(context.timeline_id), [*history, ('user', text)], mode='collab',
                         source_turn_id=active_turn_id)

    def has_workspace_retry(self, context: ConversationContext, turn_id: str, call_id: str) -> bool:
        return (turn_id, call_id) in context._workspace_retries

    async def retry_workspace_tool(
        self, context: ConversationContext, failed_turn_id: str, tool_call_id: str, emit: Emit,
    ) -> None:
        async with context._engine_lock:
            if context.permission_preset != 'workspace-write':
                raise ValueError('重试需要工作区写入权限预设')
            if context._sending or context.active_turn_id is not None:
                raise RuntimeError('重试需要等待前一回合结束')
            key = failed_turn_id, tool_call_id
            recorded = context._workspace_retries.pop(key, None)
            if recorded is None:
                raise ValueError('该工具调用没有待重试的工作区权限诊断')
            ref = self._ref(context)
            context._sending = context._retrying = True
        tool, native_turn = recorded
        summary = f'重放工具调用 {tool}'
        request = WorkspaceToolReplay(uuid4().hex, uuid4().hex, native_turn, tool_call_id)
        try:
            events = self.execution.replay_workspace_tool(ref, request)
            await self._run(context, request, summary, emit, events,
                            load_phainon(context.timeline_id), [('user', summary)], mode='collab')
        finally:
            context._sending = context._retrying = False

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
