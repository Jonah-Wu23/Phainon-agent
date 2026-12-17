import type { Framing } from './framing';
import type { StageEmbodiment, StageLipSync, StagePipeline, StageRig, StageTouch } from './embodiment-types';

export interface TouchStart { x: number; y: number; clientX: number; clientY: number; inputAt: number }

export interface SceneSize {
  width: number;
  height: number;
  pixelRatio: number;
}

export interface SceneState {
  active: boolean;
  fpsLimit?: 20;
  pauseToken?: string;
  timeline: string;
  themeId?: string;
  framing?: Framing;
  reducedMotion: boolean;
  pipeline?: StagePipeline;
  embodiment?: StageEmbodiment | null;
  lipSync?: StageLipSync | null;
}

export interface SceneInit {
  kind: 'init';
  canvas: OffscreenCanvas;
  url: string;
  loadId: number;
  size: SceneSize;
  state: SceneState;
  transparent: boolean;
  eco: boolean;
  rig?: StageRig | null;
  motionManifestUrl?: string | null;
}

export type SceneCommand = SceneInit
  | { kind: 'dispose' }
  | { kind: 'state'; state: SceneState }
  | { kind: 'size'; size: SceneSize }
  | { kind: 'move'; x: number; y: number }
  | { kind: 'hover'; hovered: boolean }
  | { kind: 'interact' }
  | ({ kind: 'touch-start' } & TouchStart)
  | { kind: 'touch-end'; timestamp: string }
  | { kind: 'touch-drag' | 'touch-cancel' }
  | { kind: 'touch-key'; inputAt: number; timestamp: string };

export interface SceneTiming {
  name: string;
  entryType: string;
  startTime: number;
  duration: number;
  detail: unknown;
}

export type SceneReply = { kind: 'progress'; fraction: number }
  | { kind: 'ready'; snapshot: ImageBitmap }
  | { kind: 'touch'; touch: StageTouch }
  | { kind: 'error'; message: string; stack?: string }
  | { kind: 'paused'; token: string }
  | { kind: 'released'; error?: { message: string; stack?: string } }
  | { kind: 'timing'; timeOrigin: number; entries: SceneTiming[] };
