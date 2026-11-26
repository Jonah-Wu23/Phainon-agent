import type {
  Approval, Message, OpenConversation, PermissionPreset, SidecarEvent, SidecarStatus, ToolCategory, WorkspaceDiagnostic,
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
}

export interface Run {
  id: string;
  phase: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  title: string;
  assistant: string;
  sourceTurnId?: string;
  error?: string;
  detail?: unknown;
  changedFiles?: string[];
}

export interface ChildWork { id: string; caption: string; ok?: boolean }
export interface Conversation extends OpenConversation {
  runs: Record<string, Run>;
  tools: Record<string, ToolRecord>;
  children: Record<string, ChildWork>;
  approvals: Record<string, Approval>;
  diagnostics: Record<string, WorkspaceDiagnostic>;
  followup?: { turnId: string; state: 'sending' | 'queued' };
  followupError?: string;
  error?: string;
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
  | { type: 'permission'; conversationId: string; preset: PermissionPreset }
  | { type: 'followup'; conversationId: string; turnId: string; state: 'sending' | 'queued' | 'failed' }
  | { type: 'event'; frame: SidecarEvent };

const emptyRun = (id: string): Run => ({ id, phase: 'queued', title: '协作任务', assistant: '' });

function replaceMessage(messages: Message[], message: Message, append = false) {
  const index = messages.findIndex(({ message_id }) => message_id === message.message_id);
  if (index === -1) return [...messages, message];
  return messages.map((old, position) => position === index
    ? { ...message, text: append ? old.text + message.text : message.text }
    : old);
}

function updateConversation(current: Conversation, frame: SidecarEvent): Conversation {
  const setRun = (id: string, edit: Partial<Run>): Conversation => ({
    ...current, runs: { ...current.runs, [id]: { ...(current.runs[id] ?? emptyRun(id)), ...edit } },
  });
  switch (frame.event) {
    case 'user.message':
      return { ...current, error: undefined, messages: replaceMessage(current.messages,
        { message_id: frame.payload.message_id, role: 'user', text: frame.payload.text }) };
    case 'character.delta':
      return { ...current, messages: replaceMessage(current.messages,
        { message_id: frame.payload.message_id, role: 'character', text: frame.payload.delta }, true) };
    case 'character.completed':
      return { ...current, messages: replaceMessage(current.messages,
        { message_id: frame.payload.message_id, role: 'character', text: frame.payload.text }) };
    case 'conversation.failed':
      return { ...current, error: frame.payload.message };
    case 'delegation.dispatched':
      return setRun(frame.payload.turn_id, {
        phase: 'queued', title: frame.payload.summary, sourceTurnId: frame.payload.source_turn_id,
      });
    case 'turn.started': {
      const { turn_id } = frame.payload;
      const started = setRun(turn_id, { phase: 'running' });
      return current.followup && current.followup.turnId === started.runs[turn_id]?.sourceTurnId
        ? { ...started, followup: undefined }
        : started;
    }
    case 'execution.followup.failed': {
      const { source_turn_id, code, message } = frame.payload;
      const queued = Object.values(current.runs).find(run => run.phase === 'queued' && run.sourceTurnId === source_turn_id);
      const next = queued ? setRun(queued.id, { phase: 'failed', error: code, detail: message }) : current;
      return { ...next, followup: current.followup?.turnId === source_turn_id ? undefined : current.followup,
        followupError: `${message} · ${code}` };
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
      return { ...current, tools: { ...current.tools, [tool_call_id]: {
        id: tool_call_id, turnId: turn_id, name: tool_name, category, summary, args, output: [],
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
      return { ...current, tools: { ...current.tools, [tool_call_id]: {
        ...tool, ok, error: error_code, exitCode: exit_code, result, diff: diff_summary, detail: raw_error,
      } } };
    }
    case 'subagent.spawned': {
      const { subagent_id, task_summary, role } = frame.payload;
      return { ...current, children: { ...current.children, [subagent_id]: {
        id: subagent_id, caption: task_summary || role || '子代理',
      } } };
    }
    case 'subagent.completed': {
      const { subagent_id, ok, summary } = frame.payload;
      return { ...current, children: { ...current.children, [subagent_id]: {
        id: subagent_id, caption: summary || current.children[subagent_id]?.caption || '子代理', ok,
      } } };
    }
    case 'approval.requested':
      return { ...current, approvals: { ...current.approvals, [frame.payload.approval_id]: frame.payload } };
    case 'approval.resolved': {
      const { [frame.payload.approval_id]: _, ...approvals } = current.approvals;
      return { ...current, approvals };
    }
    case 'permission.changed':
      return { ...current, permission_preset: frame.payload.preset };
    case 'workspace.permission.required':
      return { ...current, diagnostics: { ...current.diagnostics, [frame.payload.diagnostic_id]: frame.payload } };
    default:
      return current;
  }
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'status':
      return { ...state, status: action.status };
    case 'open': {
      const { conversation: incoming } = action;
      const existing = state.conversations[incoming.conversation_id];
      return { ...state, conversations: { ...state.conversations, [incoming.conversation_id]: {
        runs: {}, tools: {}, children: {}, approvals: {}, diagnostics: {}, ...existing, ...incoming,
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
      if (!current || (phase !== 'sending' && current.followup?.turnId !== turnId)) return state;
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
      return current ? { ...next, conversations: { ...next.conversations, [id]: updateConversation(current, frame) } } : next;
    }
  }
}
