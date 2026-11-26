import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { LibraryMethods } from '../windows/main/library';

export type TimelineId = 'pre34' | 'v36_khaslana';
export type Mode = 'chat' | 'collab';
export type PermissionPreset = 'read-only' | 'workspace-write' | 'danger-full-access' | 'auto';
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled';
export type Role = 'user' | 'character';
export type VoiceInputState = 'idle' | 'recording' | 'transcribing' | 'listening' | 'speech_started' | 'speech_ended';
export type VoicePlaybackState = 'idle' | 'synthesizing' | 'playing';
type VoiceSession = { conversation_id: string };

export interface RpcError { code: string | number; message: string }
export interface SidecarStatus { connected: boolean; error: RpcError | null }
export interface Message { message_id: string; role: Role; text: string }
export interface ConversationRef { conversation_id: string; project_path: string; timeline_id: TimelineId }
export interface ModelRoute { provider: string; model: string }
export interface OpenConversation extends ConversationRef {
  permission_preset: PermissionPreset;
  messages: Message[];
  engine_session?: { model: ModelRoute } | null;
  model_override?: ModelRoute | null;
}

export interface Approval {
  approval_id: string;
  call_id: string;
  tool_name: string;
  reason?: string;
  summary: string;
  command_or_path?: string;
}

export interface WorkspaceDiagnostic {
  code: 'workspace_permission_required';
  diagnostic_id: string;
  turn_id: string;
  project_path: string;
  summary: string;
  detail: string;
}

export type ToolCategory = 'read' | 'write' | 'shell' | 'search' | 'web' | 'mcp' | 'other';

interface Payloads {
  'user.message': { message_id: string; text: string };
  'character.delta': { message_id: string; delta: string };
  'character.completed': { message_id: string; text: string };
  'character.verdict.started': { turn_id: string };
  'character.verdict.completed': { turn_id: string; text: string };
  'conversation.failed': { code?: string; message: string };
  'delegation.dispatched': { turn_id: string; task_id: string; summary: string; source_turn_id?: string };
  'turn.started': { turn_id: string; task_id: string; model: string; permission_preset: PermissionPreset };
  'assistant.delta': { turn_id: string; delta: string };
  'tool.started': { turn_id: string; tool_call_id: string; tool_name: string; category: ToolCategory; summary: string; args: unknown };
  'tool.output': { turn_id: string; tool_call_id: string; stream: 'stdout' | 'stderr'; chunk: string };
  'tool.completed': { turn_id: string; tool_call_id: string; ok: boolean; error_code?: string; exit_code?: number; diff_summary?: unknown; result?: unknown; raw_error?: unknown };
  'execution.followup.failed': { source_turn_id: string; code: string; message: string };
  'subagent.spawned': { turn_id: string; subagent_id: string; role?: string; task_summary?: string };
  'subagent.completed': { turn_id: string; subagent_id: string; ok: boolean; summary?: string };
  'approval.requested': Approval & { turn_id: string };
  'approval.resolved': { turn_id: string; approval_id: string; outcome: ApprovalOutcome };
  'permission.changed': { preset: PermissionPreset };
  'turn.completed': { turn_id: string; task_id: string; summary: string; changed_files: string[] };
  'turn.failed': { turn_id: string; task_id: string; error_code: string; raw_error?: unknown };
  'turn.cancelled': { turn_id: string; task_id: string };
  'workspace.permission.required': WorkspaceDiagnostic;
  'voice.input.state': { state: VoiceInputState };
  'voice.asr.partial': { text: string };
  'voice.asr.final': { text: string };
  'voice.playback.state': { state: VoicePlaybackState; message_id: string };
  'voice.failed': { phase: string; code: string; message: string };
}

type Envelope = { kind: 'event'; stream_id: string; sequence: number; channel: string; timestamp: string };
export type SidecarEvent = { [K in keyof Payloads]: Envelope & {
  event: K;
  payload: Payloads[K] & { conversation_id: string };
} }[keyof Payloads];

type ExecutionInput = { conversation_id: string; turn_id: string; text: string };

interface Methods extends LibraryMethods {
  'conversation.list': [Record<string, never>, ConversationRef[]];
  'conversation.open': [{ project_path: string; timeline_id: TimelineId; conversation_id?: string; model_override?: ModelRoute }, OpenConversation];
  'conversation.send': [{ conversation_id: string; text: string; mode: Mode }, { accepted: boolean }];
  'execution.steer': [ExecutionInput, unknown];
  'execution.followup': [ExecutionInput, { accepted: boolean }];
  'execution.cancel': [{ conversation_id: string; turn_id: string }, unknown];
  'execution.permission': [{ conversation_id: string; preset: PermissionPreset }, { preset: PermissionPreset }];
  'approval.resolve': [{ conversation_id: string; approval_id: string; outcome: ApprovalOutcome }, unknown];
  'workspace.permission.repair': [{ conversation_id: string; diagnostic_id: string; confirmed: true }, { status: 'repaired' }];
  'voice.ptt.start': [VoiceSession, { state: 'recording' }];
  'voice.ptt.stop': [VoiceSession & { mode: Mode }, { text: string; submitted: boolean }];
  'voice.ptt.cancel': [VoiceSession, { state: 'idle' }];
  'voice.vad.start': [VoiceSession & { mode: Mode }, { accepted: boolean }];
  'voice.vad.stop': [VoiceSession, { state: 'idle' }];
  'voice.tts.set': [VoiceSession & { enabled: boolean }, { enabled: boolean }];
  'voice.playback.stop': [VoiceSession, { state: 'idle' }];
}

export function request<K extends keyof Methods>(method: K, params: Methods[K][0]): Promise<Methods[K][1]> {
  return invoke('sidecar_request', { method, params });
}

export const sidecarStatus = () => invoke<SidecarStatus>('sidecar_status');
export const onSidecarEvent = (handle: (frame: SidecarEvent) => void) =>
  listen<SidecarEvent>('sidecar-event', ({ payload }) => handle(payload));
export const onSidecarStatus = (handle: (status: SidecarStatus) => void) =>
  listen<SidecarStatus>('sidecar-status', ({ payload }) => handle(payload));

export function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return 'code' in error && typeof error.code === 'string' ? `${error.message} · ${error.code}` : error.message;
  }
  return '请求未完成。';
}
