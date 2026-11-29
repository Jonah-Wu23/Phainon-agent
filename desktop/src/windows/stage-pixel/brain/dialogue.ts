import type { Embodiment, SidecarEvent, VoiceInputState, VoicePlaybackState } from '../../../shared/protocol';

export type TabletState = 'idle' | 'typing' | 'listening' | 'incoming' | 'thinking' | 'replying' | 'approval';
export interface Expression { id: string; cue: Embodiment }

export class Dialogue {
  incoming?: { id: string; at: number };
  expression?: Expression;
  private completed?: string;
  private thinking = false;
  private streaming?: { id: string; turn?: string };
  private voiceInput: VoiceInputState = 'idle';
  private voicePlayback: VoicePlaybackState = 'idle';
  private lastDelta = -Infinity;
  private lastActivity = performance.now();

  ingest(event: SidecarEvent, time: number) {
    switch (event.event) {
      case 'user.message':
        this.incoming = { id: event.payload.message_id, at: time };
        this.thinking = true;
        this.completed = undefined;
        this.expression = undefined;
        break;
      case 'character.delta':
        this.thinking = false;
        this.streaming = { id: event.payload.message_id,
          turn: 'turn_id' in event.payload && typeof event.payload.turn_id === 'string' ? event.payload.turn_id : undefined };
        this.lastDelta = time;
        break;
      case 'character.completed':
        this.thinking = false;
        if (this.streaming?.id === event.payload.message_id) this.streaming = undefined;
        this.completed = event.payload.message_id;
        if (event.payload.embodiment) {
          this.expression = { id: this.completed, cue: event.payload.embodiment };
        }
        break;
      case 'visual.3d.embodiment':
        if (event.payload.message_id !== this.completed) return;
        if (this.expression?.id !== this.completed) {
          this.expression = { id: this.completed, cue: event.payload };
        }
        break;
      case 'voice.input.state':
        this.voiceInput = event.payload.state;
        break;
      case 'voice.playback.state':
        this.voicePlayback = event.payload.state;
        break;
      case 'turn.cancelled':
      case 'character.verdict.failed':
        if (this.streaming?.turn !== event.payload.turn_id) return;
        this.streaming = undefined;
        break;
      case 'conversation.failed':
        if (event.payload.turn_id && this.streaming?.turn !== event.payload.turn_id) return;
        this.streaming = undefined;
        this.thinking = false;
        this.incoming = undefined;
        break;
      default:
        return;
    }
    this.lastActivity = time;
  }

  speaking() { return !!this.streaming || this.voicePlayback === 'playing'; }
  preparing() { return this.thinking || this.voicePlayback === 'synthesizing'; }
  listening() { return this.voiceInput !== 'idle'; }

  settledFor(time: number) {
    if (this.speaking() || this.preparing() || this.listening()) {
      this.lastActivity = time;
      return 0;
    }
    return time - this.lastActivity;
  }

  mouthOpen(time: number, energy: number | undefined) {
    if (!this.speaking()) return false;
    if (energy !== undefined) return energy > 0.15;
    return !!this.streaming && time - this.lastDelta >= 0 && time - this.lastDelta < 120;
  }

  tablet(time: number, typing: boolean): TabletState {
    if (this.incoming && time - this.incoming.at < 350) return 'incoming';
    if (this.speaking()) return 'replying';
    if (this.preparing()) return 'thinking';
    if (this.listening()) return 'listening';
    return typing ? 'typing' : 'idle';
  }
}
