import type {
  Approval, ApprovalOutcome, Embodiment, Message, OpenConversation, PermissionPreset, PixelCue, SidecarEvent, SidecarStatus,
  ToolCategory, WorkspaceDiagnostic,
} from '../../shared/protocol';

export interface ToolRecord {
  id: string;
  turnId: string;
  name: string;
  summary: string;
  category: ToolCategory;
  args?: unknown;
  output: { stream: 'stdout' | 'stderr'; text: string }[];
  result?: unknown;
  diff?: unknown;
  error?: string;
  detail?: unknown;
  exitCode?: number;
  ok?: boolean;
  startedAt?: number;
  completedAt?: number;
  sandboxInterception?: { result?: unknown; detail?: unknown; exitCode?: number };
}

export interface Run {
  id: string;
  phase: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  streamId?: string;
  sourceMessageId?: string;
  title: string;
  assistant: string;
  sourceTurnId?: string;
  error?: string;
  detail?: unknown;
  changedFiles?: string[];
  verdict?: 'pending' | 'failed' | 'completed';
}

export interface ChildWork { id: string; turnId: string; caption: string; ok?: boolean }
export interface ApprovalRecord extends Approval {
  turn_id: string;
  requestedAt: string;
  resolution?: { outcome: ApprovalOutcome; timestamp: string; cursor: number; live: boolean };
}
export interface ConversationFailure { cursor: number; code?: string; message: string; sourceId?: string }
export interface Conversation extends OpenConversation {
  characterStream?: { messageId: string; streamId: string; turnId?: string };
  letterFailures: ConversationFailure[];
  runs: Record<string, Run>;
  tools: Record<string, ToolRecord>;
  children: Record<string, ChildWork>;
  approvals: Record<string, Approval & { turn_id: string }>;
  approvalRecords: Record<string, ApprovalRecord>;
  diagnostics: Record<string, WorkspaceDiagnostic>;
  cursor: number;
  pendingHistory?: SidecarEvent[];
  historyError?: string;
  pixel?: PixelCue;
  sessionTokens: number;
  celebration?: { cursor: number; timestamp: string; milestones: number[] };
  followup?: { turnId: string; state: 'sending' | 'queued' };
  followupError?: string;
}

export interface State {
  status: SidecarStatus | null;
  stream: string | null;
  sequence: number;
  conversations: Record<string, Conversation>;
}

export const initialState: State = { status: null, stream: null, sequence: -1, conversations: {} };

export type Action =
  | { type: 'status'; status: SidecarStatus }
  | { type: 'open'; conversation: OpenConversation }
  | { type: 'delete'; conversationId: string }
  | { type: 'history-start'; conversationId: string }
  | { type: 'history'; conversationId: string; frames: SidecarEvent[] }
  | { type: 'history'; conversationId: string; error: string }
  | { type: 'permission'; conversationId: string; preset: PermissionPreset }
  | { type: 'followup'; conversationId: string; turnId: string; state: 'sending' | 'queued' | 'failed' }
  | { type: 'event'; frame: SidecarEvent };

const emptyRun = (id: string): Run => ({ id, phase: 'queued', title: '协作任务', assistant: '' });

function replaceMessage(messages: Message[], message: Message, append = false) {
  const index = messages.findIndex(({ message_id }) => message_id === message.message_id);
  if (index === -1) return [...messages, message];
  return messages.map((old, position) => position === index
    ? { ...old, ...message, text: append ? old.text + message.text : message.text }
    : old);
}

function replyTurn(payload: object) {
  return 'turn_id' in payload && typeof payload.turn_id === 'string' ? payload.turn_id : undefined;
}

function updateConversation(current: Conversation, frame: SidecarEvent, historical: boolean): Conversation {
  const setRun = (id: string, edit: Partial<Run>): Conversation => {
    const terminal = edit.phase === 'completed' || edit.phase === 'failed' || edit.phase === 'cancelled';
    const approvals = terminal ? Object.fromEntries(Object.entries(current.approvals).filter(([, item]) => item.turn_id !== id))
      : current.approvals;
    return { ...current, approvals, runs: { ...current.runs,
      [id]: { ...(current.runs[id] ?? emptyRun(id)), streamId: frame.stream_id, ...edit },
    } };
  };
  switch (frame.event) {
    case 'user.message':
      return { ...current, ...(historical ? {} : { followupError: undefined }), messages: replaceMessage(current.messages,
        { message_id: frame.payload.message_id, role: 'user', text: frame.payload.text, timestamp: frame.timestamp }) };
    case 'character.delta':
      return { ...current, characterStream: { messageId: frame.payload.message_id, streamId: frame.stream_id, turnId: replyTurn(frame.payload) },
        messages: replaceMessage(current.messages,
          { message_id: frame.payload.message_id, role: 'character', text: frame.payload.delta }, true) };
    case 'character.completed':
      return { ...current,
        characterStream: current.characterStream?.messageId === frame.payload.message_id ? undefined : current.characterStream,
        messages: replaceMessage(current.messages,
          { message_id: frame.payload.message_id, role: 'character', text: frame.payload.text,
            timestamp: frame.timestamp, ...(frame.payload.embodiment ? { embodiment: frame.payload.embodiment } : {}) }) };
    case 'visual.3d.embodiment': {
      const { message_id, emotion, motion_tag, gaze_target } = frame.payload;
      const embodiment: Embodiment = { emotion, motion_tag, gaze_target };
      return { ...current, messages: current.messages.map(message =>
        message.message_id === message_id ? { ...message, embodiment } : message) };
    }
    case 'visual.pixel.state_changed': {
      if (historical && frame.stream_id !== current.event_stream_id) return current;
      const { pixel_state, active_subagents, approval } = frame.payload;
      const celebration = !historical && pixel_state === 'CELEBRATE' && current.pixel?.pixel_state !== 'CELEBRATE'
        ? { cursor: frame.storage_cursor, timestamp: frame.timestamp, milestones: [] } : current.celebration;
      return { ...current, pixel: { pixel_state, active_subagents, approval }, celebration };
    }
    case 'usage.updated': {
      const { session_total_tokens, new_milestones } = frame.payload;
      const celebration = !historical && new_milestones.length
        ? { cursor: frame.storage_cursor, timestamp: frame.timestamp, milestones: new_milestones } : current.celebration;
      return { ...current, sessionTokens: session_total_tokens, celebration };
    }
    case 'character.verdict.started':
      return setRun(frame.payload.turn_id, { verdict: 'pending' });
    case 'character.verdict.completed':
      return setRun(frame.payload.turn_id, { verdict: 'completed' });
    case 'conversation.failed':
    case 'character.verdict.failed': {
      const stream = current.characterStream;
      const turnId = frame.payload.turn_id;
      const failedStream = stream?.streamId === frame.stream_id && stream.turnId === turnId ? stream : undefined;
      const sourceId = failedStream?.messageId ?? (turnId ? current.runs[turnId]?.sourceMessageId : current.messages.at(-1)?.message_id);
      const update = turnId && current.runs[turnId]?.verdict === 'pending' ? setRun(turnId, { verdict: 'failed' }) : current;
      return { ...update, characterStream: failedStream ? undefined : stream,
        letterFailures: [...current.letterFailures, { cursor: frame.storage_cursor, code: frame.payload.code,
          message: frame.payload.message, sourceId }] };
    }
    case 'delegation.dispatched':
      return setRun(frame.payload.turn_id, {
        phase: 'queued', title: frame.payload.summary, sourceTurnId: frame.payload.source_turn_id,
        sourceMessageId: current.messages.at(-1)?.message_id,
      });
    case 'turn.started': {
      const { turn_id } = frame.payload;
      const started = setRun(turn_id, { phase: 'running' });
      return current.followup && current.followup.turnId === started.runs[turn_id]?.sourceTurnId
        ? { ...started, followup: undefined }
        : started;
    }
    case 'execution.followup.failed': {
      const { source_turn_id, turn_id, code, message } = frame.payload;
      const duplicate = code === 'FollowupAlreadyQueued';
      const target = turn_id ? current.runs[turn_id] : undefined;
      if (!duplicate && turn_id && target?.phase === 'completed' && target.verdict === 'pending') {
        const stream = current.characterStream;
        return { ...setRun(turn_id, { verdict: 'failed' }),
          characterStream: stream?.turnId === turn_id ? undefined : stream,
          letterFailures: [...current.letterFailures, { cursor: frame.storage_cursor, code, message,
            sourceId: stream?.turnId === turn_id ? stream.messageId : target.sourceMessageId }] };
      }
      const pending = !target || target.phase === 'queued' || target.phase === 'running';
      const next = !duplicate && turn_id && pending ? setRun(turn_id, {
        phase: 'failed', sourceTurnId: source_turn_id, error: code, detail: message,
      }) : current;
      const followup = !duplicate && current.followup?.turnId === source_turn_id
        && (target?.phase === 'queued' || (!turn_id && current.followup.state === 'sending'))
        ? undefined : current.followup;
      return { ...next, followup,
        followupError: historical ? current.followupError : `${message} · ${code}` };
    }
    case 'assistant.delta': {
      const { turn_id, delta } = frame.payload;
      return setRun(turn_id, { assistant: (current.runs[turn_id]?.assistant ?? '') + delta });
    }
    case 'turn.completed': {
      const { turn_id, summary, changed_files } = frame.payload;
      return setRun(turn_id, { phase: 'completed', assistant: summary, changedFiles: changed_files });
    }
    case 'turn.failed':
      return setRun(frame.payload.turn_id, { phase: 'failed', error: frame.payload.error_code, detail: frame.payload.raw_error });
    case 'turn.cancelled':
      return setRun(frame.payload.turn_id, { phase: 'cancelled' });
    case 'tool.started': {
      const { tool_call_id, turn_id, tool_name, category, summary, args } = frame.payload;
      const previous = current.tools[tool_call_id];
      return { ...current, tools: { ...current.tools, [tool_call_id]: {
        id: tool_call_id, turnId: turn_id, name: tool_name, category, summary, args,
        output: previous?.output ?? [], startedAt: frame.storage_cursor,
        sandboxInterception: previous?.sandboxInterception,
      } } };
    }
    case 'tool.output': {
      const { tool_call_id, stream, chunk } = frame.payload;
      const tool = current.tools[tool_call_id];
      if (!tool) return current;
      const last = tool.output.at(-1);
      const output = last?.stream === stream
        ? [...tool.output.slice(0, -1), { stream, text: last.text + chunk }]
        : [...tool.output, { stream, text: chunk }];
      return { ...current, tools: { ...current.tools, [tool_call_id]: { ...tool, output } } };
    }
    case 'tool.completed': {
      const { tool_call_id, turn_id, ok, error_code, exit_code, result, diff_summary, raw_error } = frame.payload;
      const tool = current.tools[tool_call_id] ?? { id: tool_call_id, turnId: turn_id, name: '工具', summary: '工具结果', category: 'other', output: [] };
      const sandboxInterception = !ok && !exit_code && error_code === 'FS_SANDBOX_DENIED'
        ? { result, detail: raw_error, exitCode: exit_code }
        : tool.sandboxInterception;
      return { ...current, tools: { ...current.tools, [tool_call_id]: {
        ...tool, ok, error: error_code, exitCode: exit_code, result, diff: diff_summary, detail: raw_error,
        completedAt: frame.storage_cursor, sandboxInterception,
      } } };
    }
    case 'subagent.spawned': {
      const { turn_id, subagent_id, task_summary, role } = frame.payload;
      return { ...current, children: { ...current.children, [subagent_id]: {
        id: subagent_id, turnId: turn_id, caption: task_summary || role || '子代理',
      } } };
    }
    case 'subagent.completed': {
      const { turn_id, subagent_id, ok, summary } = frame.payload;
      return { ...current, children: { ...current.children, [subagent_id]: {
        id: subagent_id, turnId: turn_id, caption: summary || current.children[subagent_id]?.caption || '子代理', ok,
      } } };
    }
    case 'approval.requested': {
      const id = frame.payload.approval_id;
      const approvalRecords = { ...current.approvalRecords, [id]: { ...frame.payload, requestedAt: frame.timestamp } };
      return { ...current, approvalRecords, approvals: historical && frame.stream_id !== current.event_stream_id
        ? current.approvals : { ...current.approvals, [id]: frame.payload } };
    }
    case 'approval.resolved': {
      const { approval_id, outcome } = frame.payload;
      const { [approval_id]: _, ...approvals } = current.approvals;
      const record = current.approvalRecords[approval_id];
      const approvalRecords = record ? { ...current.approvalRecords,
        [approval_id]: { ...record, resolution: { outcome, timestamp: frame.timestamp, cursor: frame.storage_cursor, live: !historical } } }
        : current.approvalRecords;
      return { ...current, approvals, approvalRecords };
    }
    case 'permission.changed':
      return { ...current, permission_preset: frame.payload.preset };
    case 'workspace.permission.required':
      // 已存档的诊断没有当前 Sidecar 进程的重试句柄。
      return historical ? current : { ...current, diagnostics: { ...current.diagnostics, [frame.payload.diagnostic_id]: frame.payload } };
    default:
      return current;
  }
}

function emptyConversation(incoming: OpenConversation): Conversation {
  return { ...incoming, characterStream: undefined, letterFailures: [],
    runs: {}, tools: {}, children: {}, approvals: {}, approvalRecords: {}, diagnostics: {}, cursor: 0, sessionTokens: 0 };
}

function applyFrame(current: Conversation, frame: SidecarEvent, historical = false) {
  if (frame.storage_cursor <= current.cursor) return current;
  return { ...updateConversation(current, frame, historical), cursor: frame.storage_cursor };
}

function restore(current: Conversation, frames: SidecarEvent[] | undefined): Conversation {
  const { pendingHistory = [], ...previous } = current;
  if (!frames) return pendingHistory.reduce((next, frame) => applyFrame(next, frame), previous);
  const liveCursors = new Set(pendingHistory.map(frame => frame.storage_cursor));
  const ordered = new Map(frames.map(frame => [frame.storage_cursor, frame]));
  for (const frame of pendingHistory) ordered.set(frame.storage_cursor, frame);
  const replayed = [...ordered.values()].sort((a, b) => a.storage_cursor - b.storage_cursor).reduce<Conversation>(
    (next, frame) => applyFrame(next, frame, !liveCursors.has(frame.storage_cursor)),
    { ...emptyConversation(previous), messages: [], pixel: undefined, followup: undefined,
      followupError: previous.followupError, celebration: previous.celebration, diagnostics: previous.diagnostics },
  );
  const projected = new Map(replayed.messages.map(message => [message.message_id, message]));
  const snapshots = new Set(previous.messages.map(message => message.message_id));
  const messages = previous.messages.map(message => ({ ...projected.get(message.message_id), ...message }));
  messages.push(...replayed.messages.filter(message => !snapshots.has(message.message_id)));
  const runs = Object.fromEntries(Object.entries(replayed.runs).map(([id, run]) => [id,
    run.streamId !== previous.event_stream_id && (run.phase === 'queued' || run.phase === 'running')
      ? { ...run, phase: 'interrupted' as const } : run,
  ]));
  const followup = previous.followup && Object.values(runs).some(run => run.phase === 'running' && run.id === previous.followup?.turnId)
    && !Object.values(runs).some(run => run.sourceTurnId === previous.followup?.turnId && run.phase !== 'queued')
    ? previous.followup : undefined;
  return { ...replayed, runs, messages, followup };
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'status':
      return { ...state, status: action.status };
    case 'open': {
      const { conversation: incoming } = action;
      const cached = state.conversations[incoming.conversation_id];
      const existing = cached?.event_stream_id === incoming.event_stream_id ? cached : undefined;
      return { ...state, conversations: { ...state.conversations, [incoming.conversation_id]: {
        ...emptyConversation(incoming), ...existing, ...incoming, pendingHistory: [],
      } } };
    }
    case 'delete': {
      const conversations = { ...state.conversations };
      delete conversations[action.conversationId];
      return { ...state, conversations };
    }
    case 'history-start': {
      const current = state.conversations[action.conversationId];
      return current && !current.pendingHistory ? { ...state, conversations: { ...state.conversations,
        [action.conversationId]: { ...current, pendingHistory: [] },
      } } : state;
    }
    case 'history': {
      const current = state.conversations[action.conversationId];
      if (!current?.pendingHistory) return state;
      const error = 'error' in action ? action.error : undefined;
      return { ...state, conversations: { ...state.conversations, [action.conversationId]: {
        ...restore(current, 'frames' in action ? action.frames : undefined), historyError: error,
      } } };
    }
    case 'permission': {
      const current = state.conversations[action.conversationId];
      return current ? { ...state, conversations: { ...state.conversations,
        [action.conversationId]: { ...current, permission_preset: action.preset },
      } } : state;
    }
    case 'followup': {
      const { conversationId, turnId, state: phase } = action;
      const current = state.conversations[conversationId];
      if (!current || (phase !== 'sending'
        && (current.followup?.turnId !== turnId || current.followup.state !== 'sending'))) return state;
      const followup = phase === 'failed' ? undefined : { turnId, state: phase };
      return { ...state, conversations: { ...state.conversations, [conversationId]: {
        ...current, followup, followupError: phase === 'sending' ? undefined : current.followupError,
      } } };
    }
    case 'event': {
      const { frame } = action;
      if (frame.stream_id === state.stream && frame.sequence <= state.sequence) return state;
      const next = { ...state, stream: frame.stream_id, sequence: frame.sequence };
      const id = frame.payload.conversation_id;
      const current = state.conversations[id];
      return current ? { ...next, conversations: { ...next.conversations, [id]: current.pendingHistory
        ? { ...current, pendingHistory: [...current.pendingHistory, frame] }
        : applyFrame(current, frame),
      } } : next;
    }
  }
}
