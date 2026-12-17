import { useEffect, useState } from 'react';
import type { PixelCue, SidecarEvent } from '../../shared/protocol';

export class WorkshopEvents {
  private celebrations = new Map<string, number>();
  private failures = new Map<string, { turn: string; at: number }>();
  failedTurn(session?: string) { return session ? this.failures.get(session)?.turn : undefined; }
  machineCue(session: string | undefined, pixel: PixelCue | undefined) {
    const failure = session && this.failures.get(session);
    if (pixel && !pixel.approval && failure && (pixel.pixel_state === 'CELEBRATE'
      || pixel.pixel_state === 'RUNNING_CMD' || performance.now() - failure.at < 5000)) {
      return { ...pixel, pixel_state: 'ERROR_ALERT' as const };
    }
    const started = session ? this.celebrations.get(session) : undefined;
    if (pixel && !pixel.approval && !failure && started !== undefined && performance.now() - started < 800
      && ['IDLE', 'DISCUSSING', 'VERDICT_SPEAKING'].includes(pixel.pixel_state)) {
      return { ...pixel, pixel_state: 'CELEBRATE' as const };
    }
    return pixel;
  }
  private notes = new Map<string, import('./interaction/StageInteractions').InteractionText>();
  text(session?: string) { return session ? this.notes.get(session) : undefined; }
  private listeners = new Set<(event: SidecarEvent) => void>();
  subscribe(listener: (event: SidecarEvent) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  capture(event: SidecarEvent) {
    const id = event.payload.conversation_id;
    if (event.event === 'turn.failed' || event.event === 'workspace.permission.required'
      || (event.event === 'tool.completed' && !event.payload.ok)) {
      this.failures.set(id, { turn: event.payload.turn_id, at: performance.now() });
    } else if (event.event === 'turn.started' || event.event === 'tool.started'
      || (event.event === 'tool.completed' && event.payload.ok)) {
      this.failures.delete(id);
    }
    // 连续的庆祝和裁决事件可能在同一绘制帧前送达，保留真实庆祝动作的播放时长。
    if (event.event === 'visual.pixel.state_changed' && event.payload.pixel_state === 'CELEBRATE' && !this.failures.has(id)) {
      this.celebrations.set(id, performance.now());
    } else if (event.event === 'turn.started' || this.failures.has(id)) this.celebrations.delete(id);
    const notes = this.notes.get(id) ?? {};
    if (event.event === 'delegation.dispatched') this.notes.set(id, { delegationSummary: event.payload.summary });
    if (event.event === 'subagent.spawned') this.notes.set(id, { ...notes,
      owlSummaries: { ...notes.owlSummaries, [event.payload.subagent_id]: event.payload.task_summary } });
    if (event.event === 'tool.started') {
      const { category, summary } = event.payload;
      const field = category === 'write' ? 'recentChange' : category === 'shell' ? 'recentCommand'
        : category === 'read' || category === 'search' ? 'recentRead' : undefined;
      if (field) this.notes.set(id, { ...notes, [field]: summary });
    }
    for (const listener of this.listeners) listener(event);
  }
}

export interface WorkshopStatus {
  characterId?: string;
  characterName?: string;
  session?: string;
  pixel?: PixelCue;
  connected: boolean;
  speaking?: string;
  typing: boolean;
  events: WorkshopEvents;
  approval: (id: string) => void;
  openFailure: () => void;
  focusInput: () => void;
}

export function useWorkshopStage(status: WorkshopStatus, hovered: boolean) {
  const { session, pixel, connected, speaking, events } = status;
  const working = !!pixel && !['IDLE', 'DISCUSSING'].includes(pixel.pixel_state);
  const [recent, setRecent] = useState<string>();
  const [visiting, setVisiting] = useState<string>();
  const [away, setAway] = useState<string>();
  useEffect(() => events.subscribe(event => {
    if (event.payload.conversation_id === session && event.event === 'user.message') setVisiting(undefined);
  }), [events, session]);
  useEffect(() => {
    if (!session || !connected) { setRecent(undefined); return; }
    if (working) { setRecent(session); return; }
    setAway(undefined);
    if (hovered || speaking || recent !== session) return;
    const timer = window.setTimeout(() => setRecent(undefined), 8000);
    return () => clearTimeout(timer);
  }, [session, connected, working, hovered, speaking, recent]);
  const shown = !!session && connected && away !== session && (working || recent === session || visiting === session);
  return { shown, label: shown ? (working ? `看看${status.characterName ?? '角色'}` : '近一点看他') : (working ? '回工坊' : '去工坊看看'),
    visit: () => {
      if (shown) { setVisiting(undefined); setRecent(undefined); setAway(working ? session : undefined); }
      else { setAway(undefined); setVisiting(working ? undefined : session); }
    },
  };
}
