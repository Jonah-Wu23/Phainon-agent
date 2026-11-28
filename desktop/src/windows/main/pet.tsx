import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/protocol';
import type { PixelState } from '../../shared/protocol';
import type { Conversation } from './state';
import { usePetFrames } from './pet-frames';
import type { PetPack, PetState } from './pet-frames';
import { requestPetMotionPermission, usePetShake } from './pet-motion';
import { PetPlayer } from './pet-player';
import './pet.css';

const WORKING = new Set<PixelState>(['DELEGATING', 'READING', 'CODING', 'RUNNING_CMD']);
const LOOPS = { celebrate: 2, dizzy: 3, heart: 2 } as const;
const LABEL: Record<PetState, string> = {
  sleep: '睡觉', idle: '待机', busy: '执行任务', attention: '警觉', celebrate: '庆祝', dizzy: '眩晕', heart: '示爱',
};

type Instant = keyof typeof LOOPS;
interface Cue { state: Instant; id: number }
export interface PetActions {
  pendingApprovalId?: string;
  unresolvedPermissionDiagnostic?: boolean;
  approvalAccepted?: { id: string; requestedAt: number; acceptedAt: number };
  connectionError?: string;
  onFocusApproval?: (id: string) => void;
  onOpenError?: () => void;
}

export function ComposerPet({ pack, pixel, conversation, connected, pendingApprovalId, approvalAccepted,
  connectionError, onFocusApproval, onOpenError, unresolvedPermissionDiagnostic }: PetActions & {
  pack: PetPack;
  pixel: PixelState;
  conversation: Conversation;
  connected: boolean;
}) {
  const decoded = usePetFrames(pack);
  const [cue, setCue] = useState<Cue>();
  const [notice, setNotice] = useState(false);
  const [motionError, setMotionError] = useState<string>();
  const [idle, setIdle] = useState({ index: -1, rounds: 3 });
  const counter = useRef(0);
  const lastCelebrate = useRef<number | undefined>(undefined);
  const lastApproval = useRef<string | undefined>(undefined);
  const shakeAfter = useRef(0);
  const currentCue = useRef<Cue | undefined>(undefined);
  const interruptedByError = useRef(false);
  const failed = pixel === 'ERROR_ALERT';
  const approvals = Object.keys(conversation.approvals);
  const approvalId = pendingApprovalId ?? conversation.pixel?.approval?.approval_id ?? approvals[0];
  const attention = pixel === 'WAITING_APPROVAL' || Boolean(approvalId) || unresolvedPermissionDiagnostic;
  const showCue = connected && cue && !(failed && !interruptedByError.current) ? cue : undefined;
  let state: PetState;
  if (!connected) state = 'sleep';
  else if (showCue) state = showCue.state;
  else if (failed) state = 'dizzy';
  else if (attention) state = 'attention';
  else state = WORKING.has(pixel) ? 'busy' : 'idle';

  const trigger = useCallback((next: Instant) => {
    if (currentCue.current?.state === 'dizzy') shakeAfter.current = performance.now() + 4000;
    const entry = { state: next, id: ++counter.current };
    currentCue.current = entry;
    setCue(entry);
  }, []);
  const shake = useCallback(() => {
    if (currentCue.current?.state !== 'dizzy' && performance.now() >= shakeAfter.current) trigger('dizzy');
  }, [trigger]);
  usePetShake(connected && !failed, shake);
  useEffect(() => {
    if (connected && !failed) { interruptedByError.current = false; return; }
    if (failed && connected && interruptedByError.current) return;
    interruptedByError.current = connected && failed;
    if (currentCue.current?.state === 'dizzy') shakeAfter.current = performance.now() + 4000;
    currentCue.current = undefined;
    setCue(undefined);
  }, [connected, failed]);

  const celebration = conversation.celebration;
  useEffect(() => {
    if (!celebration || lastCelebrate.current === celebration.cursor) return;
    lastCelebrate.current = celebration.cursor;
    if (connected && Date.now() - Date.parse(celebration.timestamp) < 3200) trigger('celebrate');
  }, [celebration, connected, trigger]);
  useEffect(() => {
    if (!approvalAccepted || lastApproval.current === approvalAccepted.id) return;
    lastApproval.current = approvalAccepted.id;
    const elapsed = approvalAccepted.acceptedAt - approvalAccepted.requestedAt;
    if (connected && elapsed >= 0 && elapsed <= 3000) trigger('heart');
  }, [approvalAccepted, connected, trigger]);
  useEffect(() => { if (connected) setNotice(false); }, [connected]);

  const idleUrls = pack.states.idle ?? [];
  const idleCount = idleUrls.length;
  useEffect(() => {
    if (state !== 'idle' || !idleCount) return;
    setIdle({ index: Math.floor(Math.random() * idleCount), rounds: 3 + Math.floor(Math.random() * 3) });
  }, [state, idleCount]);

  function finished() {
    if (showCue) {
      if (currentCue.current?.id !== showCue.id) return;
      if (showCue.state === 'dizzy') shakeAfter.current = performance.now() + 4000;
      currentCue.current = undefined;
      setCue(undefined);
    } else if (state === 'idle' && idleCount > 1) {
      const index = (idle.index + 1 + Math.floor(Math.random() * (idleCount - 1))) % idleCount;
      setIdle({ index, rounds: 3 + Math.floor(Math.random() * 3) });
    }
  }

  function activate() {
    void requestPetMotionPermission()?.catch(cause => setMotionError(errorText(cause)));
    if (state === 'sleep') { setNotice(open => !open); return; }
    if (state === 'attention') { if (approvalId) onFocusApproval?.(approvalId); return; }
    if (state === 'dizzy' && failed) { onOpenError?.(); return; }
    trigger('heart');
  }

  const index = state === 'idle' ? Math.max(idle.index, 0) : 0;
  const url = pack.states[state]?.[index];
  const selected = url ? decoded?.clips?.get(url) : undefined;
  const clip = selected ?? decoded?.poster;
  let rounds = Infinity;
  if (showCue) rounds = LOOPS[showCue.state];
  else if (state === 'idle' && idleCount > 1) rounds = idle.rounds;
  let reason: string | undefined;
  if (state === 'attention') reason = approvals.length ? '有 ' + approvals.length + ' 项待批准'
    : unresolvedPermissionDiagnostic ? '工作区权限待修复' : '等待授权';
  if (state === 'dizzy') reason = failed ? '执行异常' : '窗口摇晃';
  if (state === 'sleep') reason = '工坊离线';
  const label = reason ? LABEL[state] + ' · ' + reason : LABEL[state];
  const problem = decoded?.error ?? motionError;
  return <>
    {clip ? <button className="composer-pet" type="button" data-pet={state} data-clip={selected ? new URL(url!).pathname.split('/').at(-1) : 'poster'}
      aria-label={label} title={label} onClick={activate} aria-expanded={state === 'sleep' ? notice : undefined}>
      <PetPlayer key={state + ':' + index + ':' + (showCue?.id ?? 0)} clip={clip} rounds={rounds} poster={!selected} stillIdle={state === 'idle'} onEnd={finished} />
    </button> : null}
    {state === 'sleep' && notice ? <span className="pet-notice" role="status">{connectionError ?? '工坊离线'}</span> : null}
    {problem ? <span role="status" className="pet-error">宠物素材：{problem}</span> : null}
  </>;
}
