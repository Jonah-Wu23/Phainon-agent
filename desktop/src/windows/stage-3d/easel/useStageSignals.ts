import { useEffect, useState } from 'react';
import { onStageEvent } from '../../../shared/protocol';
import type { Embodiment, LipEnergy, VoiceInputState } from '../../../shared/protocol';
import type { StagePipeline } from '../scene/embodiment-types';

interface Signals {
  session?: string;
  pipeline: StagePipeline;
  embodiment?: Embodiment & { message_id: string };
  lipSync?: LipEnergy;
}

const idle: Signals = { pipeline: 'idle' };

export function useStageSignals(session?: string) {
  const [signals, setSignals] = useState<Signals>(idle);
  useEffect(() => {
    let subscribed = true;
    let playing: string | undefined;
    let recoverPlayback = true;
    let voiceStream: string | undefined;
    let voiceSequence = -1;
    const retiredVoiceStreams = new Set<string>();
    let thinking = false;
    let input: VoiceInputState = 'idle';
    setSignals({ session, pipeline: 'idle' });
    if (!session) return;
    const listener = onStageEvent(frame => {
      if (!subscribed || frame.payload.conversation_id !== session) return;
      const patch: Partial<Signals> = {};
      const newVoiceStream = frame.stream_id !== voiceStream;
      if (frame.event === 'voice.playback.state' || frame.event === 'visual.3d.lip_sync'
        || (frame.event === 'voice.failed' && frame.payload.phase === 'playback')) {
        if (newVoiceStream) {
          if (retiredVoiceStreams.has(frame.stream_id)) return;
          if (voiceStream !== undefined) retiredVoiceStreams.add(voiceStream);
          voiceStream = frame.stream_id;
          voiceSequence = -1;
          playing = undefined;
          recoverPlayback = true;
          patch.lipSync = undefined;
        }
        if (frame.sequence <= voiceSequence) return;
        voiceSequence = frame.sequence;
      }
      switch (frame.event) {
        case 'visual.3d.embodiment':
          patch.embodiment = frame.payload;
          break;
        case 'voice.playback.state':
          recoverPlayback = false;
          playing = frame.payload.state === 'playing' ? frame.payload.message_id : undefined;
          patch.lipSync = undefined;
          break;
        case 'voice.failed':
          if (frame.payload.phase === 'playback') {
            recoverPlayback = false;
            playing = undefined;
            patch.lipSync = undefined;
          } else input = 'idle';
          break;
        case 'voice.input.state':
          input = frame.payload.state;
          break;
        case 'user.message':
        case 'character.delta':
          thinking = true;
          break;
        case 'turn.failed':
        case 'character.completed':
          thinking = false;
          break;
        case 'visual.3d.lip_sync':
          // 切窗可能错过 playing；非零实时能量可以恢复播放，末尾归零不能触发恢复。
          if (recoverPlayback && frame.payload.energy > 0) {
            playing = frame.payload.message_id;
            recoverPlayback = false;
          }
          if (frame.payload.message_id === playing) patch.lipSync = frame.payload;
          else if (!newVoiceStream) return;
          break;
        default:
          return;
      }
      const pipeline: StagePipeline = playing ? 'speaking' : input === 'speech_started' ? 'vad_active'
        : input === 'listening' || input === 'recording' ? 'listening' : thinking ? 'thinking' : 'idle';
      setSignals(value => ({ ...value, ...patch, session, pipeline }));
    });
    return () => {
      subscribed = false;
      void listener.then(stop => stop());
    };
  }, [session]);
  const current = signals.session === session ? signals : idle;
  return { pipeline: current.pipeline, embodiment: current.embodiment, lipSync: current.lipSync };
}
