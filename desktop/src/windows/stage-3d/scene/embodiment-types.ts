import type { Embodiment, StageTouchInput } from '../../../shared/protocol';

export interface StageRig {
  arm_spread?: number;
  portrait?: import('./portrait').PortraitRig;
  bone_aliases?: Record<string, string>;
  viseme_morphs?: Record<string, string>;
}

export type StageEmbodiment = Embodiment & { message_id: string };
export interface StageLipSync { message_id: string; energy: number; viseme?: string | null }
export type StagePipeline = 'idle' | 'listening' | 'vad_active' | 'thinking' | 'speaking' | 'error';
export const hitZones = ['head', 'face', 'eyes', 'hand', 'shoulder', 'body'] as const;
export type StageHitZone = (typeof hitZones)[number];
export type StageGesture = StageTouchInput['gesture'];
export interface StageTouch { hit_zone: StageHitZone; gesture: StageGesture; timestamp: string }
