import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { LibraryMethods } from '../windows/main/library';

export type PhainonTimeline = 'pre34' | 'v36_khaslana';
export type TimelineId = string;
export const defaultRole = 'phainon';
export const hasGallery = (id: string): id is PhainonTimeline => id === 'pre34' || id === 'v36_khaslana';
export interface CharacterSummary {
  character_id: string; name: string; builtin: boolean; default_timeline: TimelineId;
  timelines: { id: TimelineId; label: string; summary: string }[];
  assistant: { id: string; name: string };
}
export type PermissionPreset = 'read-only' | 'workspace-write' | 'danger-full-access' | 'auto';
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled';
export type Role = 'user' | 'character';
export type VoiceInputState = 'idle' | 'recording' | 'transcribing' | 'listening' | 'speech_started' | 'speech_ended';
export type VoicePlaybackState = 'idle' | 'synthesizing' | 'playing';
type VoiceSession = { conversation_id: string };

export type RemoteMode = 'off' | 'lan' | 'tunnel';
export type RemotePortrait = readonly [file: string, crop: readonly [number, number, number], gain?: number];
export interface RemoteArtwork { title: string; fx: number; fy: number; stripX?: number; stripY?: number; stripZoom?: number }
export interface RemoteDevice { device_id: string; name: string; paired_at: string; last_seen_at: string }
export interface RemoteStatus {
  mode: RemoteMode; state: 'off' | 'starting' | 'ready' | 'failed'; address: string | null; error: string | null;
  lan_ip: string | null; interfaces: { name: string; ip: string }[]; devices: RemoteDevice[];
  pairing: { code: string; expires_at: string; qr: string } | null;
}

export interface RpcError { code: string | number; message: string }
export interface SidecarStatus { connected: boolean; error: RpcError | null }
export interface Embodiment {
  emotion: 'neutral' | 'happy' | 'gentle' | 'focused' | 'surprised' | 'sad' | 'worried';
  motion_tag: string | null;
  gaze_target: 'user' | 'desk' | 'assistant' | 'away';
}
export type PixelState = 'IDLE' | 'DISCUSSING' | 'DELEGATING' | 'READING' | 'CODING' | 'RUNNING_CMD'
  | 'WAITING_APPROVAL' | 'CELEBRATE' | 'ERROR_ALERT' | 'VERDICT_SPEAKING';
export interface PixelCue {
  pixel_state: PixelState;
  active_subagents: string[];
  approval: { approval_id: string; tool_name: string; summary: string } | null;
}
export interface Message { message_id: string; role: Role; text: string; timestamp?: string; embodiment?: Embodiment }
export type ConnectionChannel = 'standard_api' | 'dsh_subscription';
export interface ConnectionProfile extends ModelRoute { channel: ConnectionChannel; base_url: string; api_key_set: boolean; reasoning_effort?: string | null }
export interface ConnectionSettings { dsh_exe: string; share_dialogue: boolean; dialogue: ConnectionProfile; execution: ConnectionProfile }
export type ProfilePatch = Partial<Omit<ConnectionProfile, 'api_key_set'>> & { api_key?: string };
export type ConnectionTarget = 'dialogue' | 'execution';
type Probe = { target?: ConnectionTarget; channel?: ConnectionChannel; dsh_exe?: string; profile?: ProfilePatch; tools?: boolean };
export type LightPreference = 'timeline' | PhainonTimeline;
export interface DesktopPreferences {
  gallery_dir: string; backdrops: Partial<Record<PhainonTimeline, string>>;
  power_saver: boolean; partner_active_during_work: boolean; theme: LightPreference;
  motion: 'system' | 'reduce' | 'full'; ptt_key: 'off' | 'F8' | 'F9' | 'F10'; vad_threshold: number;
  voice_provider: 'dashscope' | 'local'; sensevoice_url: string; gpt_sovits_url: string;
  voice_reference_audio: string; voice_reference_text: string;
  dashscope_base_url: string; dashscope_api_key_set: boolean; voice_key_set: boolean; voice_base_url_set: boolean;
  voices_set: string[]; voice_available: boolean; default_voice_set: boolean; bundled_phainon_voice_available: boolean;
}
export type PreferencePatch = Partial<Pick<DesktopPreferences,
  'gallery_dir' | 'backdrops' | 'power_saver' | 'partner_active_during_work' | 'theme' | 'motion' | 'ptt_key' | 'vad_threshold'
  | 'voice_provider' | 'sensevoice_url' | 'gpt_sovits_url' | 'voice_reference_audio' | 'voice_reference_text'
  | 'dashscope_base_url'>> & { dashscope_api_key?: string; clear_dashscope_api_key?: boolean };
export type StageRequest = { character_id: string; timeline_id?: TimelineId };
export type VoiceEnrollmentSource = { source: 'bundled_character' | 'bundled_phainon'; path?: never } | { source: 'file'; path: string };
type VoiceEnrollmentRequest = Required<StageRequest> & VoiceEnrollmentSource & { apply_both_timelines?: boolean };
type ScopedAssetUrl = `phainon-asset://localhost/${'characters' | 'bundled' | 'backdrops'}/${string}`;
interface StageOutfit {
  outfit_id: string;
  name: string;
  pmx_url: ScopedAssetUrl;
  rig_url: ScopedAssetUrl;
  rig?: NonNullable<StageAssets['rig']>;
  preview_url: ScopedAssetUrl | null;
}
interface AvatarAsset { url: ScopedAssetUrl; preview_44_url?: ScopedAssetUrl; preview_96_url?: ScopedAssetUrl }
export interface StageAssets extends StageRequest {
  pack: Pick<CharacterSummary, 'name' | 'builtin' | 'timelines' | 'assistant'> & {
    voice_reference_available: boolean; workshop: object | null;
    theme: { skin: string; mode: 'light' | 'dark'; tokens: Partial<Record<'light' | 'dark', Record<string, string>>> & {
      stage?: { shot: 'bust' | 'full'; initial?: 'light' | 'dark' } & Record<'light' | 'dark', { id: string; label: string; lighting: string }>;
    } };
  };
  theme_id: string; theme: Record<string, string> | null; pmx_url: ScopedAssetUrl | null;
  rig_url: ScopedAssetUrl | null; motion_manifest_url: ScopedAssetUrl | null; outfit_id: string | null;
  outfits: StageOutfit[];
  rig: { arm_spread?: number; bone_aliases?: Record<string, string>; viseme_morphs?: Record<string, string> } | null;
  pixel: { manifest_url: ScopedAssetUrl; sheet_url: ScopedAssetUrl } | null;
  composer_pet: { manifest_url: ScopedAssetUrl; states: Record<string, ScopedAssetUrl[]> } | null;
  avatar: { static_url: ScopedAssetUrl | null; emotions: Partial<Record<Embodiment['emotion'], AvatarAsset>> };
}
export interface ConversationRef {
  last_message_at?: string | null;
  conversation_id: string; project_path: string; timeline_id: TimelineId; character_id?: string; character_name?: string;
  assistant_name?: string; theme_skin?: string; theme_tokens?: StageAssets['pack']['theme']['tokens'];
}
export interface ModelRoute { provider: string; model: string }
export interface DshModelRoute extends ModelRoute {
  display_name?: string; name?: string; description?: string; badge?: string;
  input_modalities?: string[];
  source?: string; source_version?: string;
  registered?: boolean; status?: string;
  tools?: string; error?: string;
}
export interface ConnectionCheck { ok: boolean | null; status: string; detail?: string }
export interface ConnectionChecks {
  runtime: ConnectionCheck; sdk: ConnectionCheck; route: ConnectionCheck;
  text: ConnectionCheck; tools: ConnectionCheck;
}
export interface ConnectionTestResult extends ModelRoute {
  ok: boolean; channel?: ConnectionChannel; checks: ConnectionChecks; error?: RpcError;
}
export interface DshProbePlugin {
  available: boolean; version: string | null; minimum: string | null;
  catalogVersion?: string | null; dshRange?: string | null;
  compatible: boolean; error: string | null;
}
export interface DshProbeWarning {
  code: 'version-unverified'; package?: string; verified?: string; actual?: string;
  range?: string; rangeLabel?: string;
}
export interface DshProbeResult {
  node?: { version: string; required: string }; supported?: string;
  found: boolean; path: string; stage: string; ready: boolean;
  compatibility?: 'verified' | 'unverified' | 'incompatible' | 'unknown';
  version?: Record<string, string>; verified?: Record<string, string> | null;
  range?: string | null; rangeLabel?: string | null; warnings?: DshProbeWarning[];
  plugin?: DshProbePlugin | null;
  diagnostics?: string[]; error?: RpcError;
}
export interface OpenConversation extends ConversationRef {
  event_stream_id: string;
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
  tool_call_id: string;
  turn_id: string;
  project_path: string;
  summary: string;
  detail: string;
}

export type ToolCategory = 'read' | 'write' | 'shell' | 'search' | 'web' | 'mcp' | 'other';

export interface StageTouchInput {
  hit_zone: 'head' | 'face' | 'eyes' | 'hand' | 'shoulder' | 'body';
  gesture: 'tap' | 'double_tap' | 'long_press' | 'drag';
  timestamp: string;
}
export interface LipEnergy { message_id: string; energy: number }
interface Payloads {
  'remote.status.changed': Record<never, never>;
  'remote.artwork.changed': { revision: number };
  'user.touch': StageTouchInput & { message_id: string; character_id: string; count: number };
  'usage.updated': { turn_id: string; input_tokens: number; output_tokens: number; session_total_tokens: number; new_milestones: number[] };
  'user.message': { message_id: string; text: string };
  'character.delta': { message_id: string; delta: string };
  'character.completed': { message_id: string; text: string; embodiment?: Embodiment };
  'visual.3d.embodiment': Embodiment & { message_id: string; turn_id?: string };
  'visual.pixel.state_changed': PixelCue;
  'character.verdict.started': { turn_id: string };
  'character.verdict.completed': { turn_id: string; text: string };
  'character.verdict.failed': { turn_id: string; code: string; message: string };
  'conversation.failed': { turn_id?: string; code?: string; message: string };
  'delegation.dispatched': { turn_id: string; task_id: string; summary: string; source_turn_id?: string };
  'turn.started': { turn_id: string; task_id: string; model: string; permission_preset: PermissionPreset };
  'assistant.delta': { turn_id: string; delta: string };
  'tool.started': { turn_id: string; tool_call_id: string; tool_name: string; category: ToolCategory; summary: string; args: unknown };
  'tool.output': { turn_id: string; tool_call_id: string; stream: 'stdout' | 'stderr'; chunk: string };
  'tool.completed': { turn_id: string; tool_call_id: string; ok: boolean; error_code?: string; exit_code?: number; diff_summary?: unknown; result?: unknown; raw_error?: unknown };
  'execution.followup.failed': { source_turn_id: string; turn_id?: string; code: string; message: string };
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
  'voice.preview.state': { playback_id: string; state: 'synthesizing' | 'playing' | 'stopped' | 'completed' | 'failed'; error?: RpcError };
  'voice.failed': { phase: string; code: string; message: string; stage?: string; request_id?: string };
}

type Envelope = { kind: 'event'; stream_id: string; sequence: number; channel: string; timestamp: string; storage_cursor: number };
export type SidecarEvent = { [K in keyof Payloads]: Envelope & {
  event: K;
  payload: Payloads[K] & { conversation_id: string };
} }[keyof Payloads];

type ExecutionInput = { conversation_id: string; turn_id: string; text: string };

interface Methods extends LibraryMethods {
  'remote.status': [Record<string, never>, RemoteStatus];
  'remote.configure': [{ mode: RemoteMode; lan_ip?: string }, RemoteStatus];
  'remote.issue': [Record<string, never>, RemoteStatus];
  'remote.revoke': [{ device_id: string }, RemoteStatus];
  'remote.select': [{ conversation_id: string | null; artwork?: RemoteArtwork & { file: string }; portraits?: Readonly<Record<string, RemotePortrait>> }, { selected: true }];
  'interaction.3d.touch': [StageTouchInput & { conversation_id: string; character_id: string },
    { accepted: true; message_id: string; count: number }];
  'settings.desktop.get': [Record<string, never>, DesktopPreferences];
  'settings.desktop.save': [PreferencePatch, DesktopPreferences];
  'settings.voice.bind': [Required<StageRequest> & { voice: string }, DesktopPreferences];
  'settings.voice.preview': [Required<StageRequest> & { playback_id: string }, { playback_id: string }];
  'settings.voice.preview.stop': [{ playback_id: string }, { accepted: boolean }];
  'settings.voice.probe_local': [Record<string, never>, { reachable: true }];
  'settings.voice.probe_cloud': [Record<string, never>, { reachable: true }];
  'settings.voice.enroll': [VoiceEnrollmentRequest, { preferences: DesktopPreferences; voice_id: string }];
  'settings.connections.get': [Record<string, never>, ConnectionSettings];
  'settings.connections.save': [{ dsh_exe?: string; share_dialogue?: boolean; dialogue?: ProfilePatch; execution?: ProfilePatch }, ConnectionSettings & { effective_after_active_turn: boolean }];
  'settings.connections.models': [Probe, DshModelRoute[]];
  'settings.connections.test': [Probe, ConnectionTestResult];
  'settings.connections.probe': [{ dsh_exe?: string }, DshProbeResult];
  'settings.connections.open_destination': [{ destination: 'download' | 'desktop' | 'plugin'; dsh_exe?: string }, { opened: true }];
  'library.stage.assets': [StageRequest, StageAssets];
  'library.characters.list': [Record<string, never>, CharacterSummary[]];
  'library.theme.set': [{ character_id: string; theme: Record<string, string> | null }, StageAssets];
  'library.outfits.import': [{ character_id: string; path: string; outfit_id?: string }, string];
  'library.outfits.select': [StageRequest & { outfit_id: string }, StageAssets];
  'library.avatar.bind': [{ character_id: string; emotion: string; crop?: [number, number, number, number] } &
    ({ path: string; image?: never } | { image: { name: string; base64: string }; path?: never }), StageAssets];
  'library.pixel.bind': [{ character_id: string; path: string }, StageAssets];
  'library.pet.bind': [{ character_id: string; path: string }, StageAssets];
  'conversation.list': [Record<string, never>, ConversationRef[]];
  'conversation.delete': [{ conversation_id: string }, { deleted: true }];
  'conversation.open': [{ project_path: string; timeline_id: TimelineId; character_id: string; conversation_id?: string; model_override?: ModelRoute }, OpenConversation];
  'events.list': [{ conversation_id: string; after?: number }, SidecarEvent[]];
  'conversation.send': [{ conversation_id: string; text: string }, { accepted: boolean }];
  'conversation.verdict.retry': [{ conversation_id: string; turn_id: string }, { accepted: boolean }];
  'execution.steer': [ExecutionInput, unknown];
  'execution.followup': [ExecutionInput, { accepted: boolean }];
  'execution.cancel': [{ conversation_id: string; turn_id: string }, unknown];
  'execution.permission': [{ conversation_id: string; preset: PermissionPreset }, { preset: PermissionPreset }];
  'approval.resolve': [{ conversation_id: string; approval_id: string; outcome: ApprovalOutcome }, unknown];
  'workspace.permission.repair': [{ conversation_id: string; diagnostic_id: string; confirmed: true }, { status: 'repaired' }];
  'voice.ptt.start': [VoiceSession, { state: 'recording' }];
  'voice.ptt.stop': [VoiceSession, { text: string; submitted: boolean }];
  'voice.ptt.cancel': [VoiceSession, { state: 'idle' }];
  'voice.vad.start': [VoiceSession, { accepted: boolean }];
  'voice.vad.stop': [VoiceSession, { state: 'idle' }];
  'voice.tts.set': [VoiceSession & { enabled: boolean }, { enabled: boolean }];
  'voice.playback.stop': [VoiceSession, { state: 'idle' }];
  'voice.playback.retry': [VoiceSession & { message_id: string }, { accepted: true }];
}

export function request<K extends keyof Methods>(method: K, params: Methods[K][0]): Promise<Methods[K][1]> {
  return invoke('sidecar_request', { method, params });
}

export const sidecarStatus = () => invoke<SidecarStatus>('sidecar_status');
type LipFrame = Omit<Envelope, 'storage_cursor'> & { event: 'visual.3d.lip_sync';
  payload: LipEnergy & { conversation_id: string } };
export const onStageEvent = (handle: (frame: SidecarEvent | LipFrame) => void) =>
  listen<SidecarEvent | LipFrame>('sidecar-event', ({ payload }) => handle(payload));
export const onSidecarEvent = (handle: (frame: SidecarEvent) => void) =>
  onStageEvent(frame => { if (frame.event !== 'visual.3d.lip_sync') handle(frame); });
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

const VOICE_STAGE: Record<string, string> = {
  connect: '连接百炼', send_text: '提交合成文本', first_audio: '接收首段音频',
  stream_audio: '接收后续音频', preview: '试听',
};

export function voiceErrorText(error: unknown): string {
  const message = errorText(error);
  if (!error || typeof error !== 'object') return message;
  const stage = 'stage' in error && typeof error.stage === 'string' ? VOICE_STAGE[error.stage] : undefined;
  const requestId = 'request_id' in error && typeof error.request_id === 'string' ? error.request_id : undefined;
  return [stage, message, requestId && `请求 ID ${requestId}`].filter(Boolean).join(' · ');
}
