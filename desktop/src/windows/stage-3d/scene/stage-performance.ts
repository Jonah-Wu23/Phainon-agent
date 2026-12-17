import { Vector2, type SkinnedMesh } from 'three';
import type { ModelMorphs } from '../model/morphs';
import type { StageGesture, StageHitZone, StageRig } from './embodiment-types';
import { IdleMotion, type CameraFraming } from './framing';
import { MotionManifest } from './motion-manifest';
import type { SceneState } from './worker-protocol';
import { StageVmd } from './vmd';

export class StagePerformance {
  private readonly pose: IdleMotion;
  private readonly vmd: StageVmd;
  private readonly targets = new Map<number, number>();
  private readonly weights = new Map<number, number>();
  private readonly composed = new Map<number, number>();
  private readonly center = new Vector2();
  private readonly mouth: number | undefined;
  lipDriven = false;
  private manifest?: MotionManifest;
  private cue?: SceneState['embodiment'];
  private timeline?: string;

  constructor(private readonly mesh: SkinnedMesh, private readonly morphs: ModelMorphs,
    camera: CameraFraming, private readonly rig: StageRig | null | undefined, signal: AbortSignal,
    onError: (error: unknown) => void) {
    this.pose = new IdleMotion(camera);
    this.vmd = new StageVmd(mesh, signal, onError);
    const visemes = rig?.viseme_morphs;
    this.mouth = this.index(visemes?.a ?? Object.values(visemes ?? {})[0]);
  }

  async prepareManifest(manifest: MotionManifest, timeline: string) {
    const idle = manifest.pipeline(timeline, 'idle');
    if (idle) await this.vmd.preload(idle);
    this.manifest = manifest;
  }

  touch(now: number, x: number) {
    this.pose.touch(now, x);
  }

  playTouch(timeline: string, zone: StageHitZone, gesture: StageGesture) {
    const url = this.manifest?.touch(timeline, zone, gesture);
    if (url) this.vmd.play(url);
  }

  update(now: number, elapsed: number, delta: number, pointer: Vector2, state: SceneState, counterYaw: number) {
    const pipeline = state.pipeline === 'error' ? 'idle' : state.pipeline ?? 'idle';
    this.vmd.setBaseline(this.manifest?.pipeline(state.timeline, pipeline));
    const cue = state.embodiment;
    if (this.timeline !== state.timeline || this.cue?.message_id !== cue?.message_id ||
      this.cue?.emotion !== cue?.emotion || this.cue?.motion_tag !== cue?.motion_tag) {
      this.timeline = state.timeline;
      this.cue = cue;
      const emotion = cue && this.manifest?.emotion(state.timeline, cue.emotion);
      this.targets.clear();
      if (emotion) for (const [morph, weight] of emotion.morphs) {
        const index = this.index(morph);
        if (index !== undefined) this.targets.set(index, weight);
      }
      const motion = (cue?.motion_tag && this.manifest?.named(state.timeline, cue.motion_tag)) || (emotion && emotion.motion);
      if (motion) this.vmd.play(motion);
    }
    this.pose.clearOffsets();
    this.vmd.update(delta);
    const gaze = pipeline === 'listening' || pipeline === 'vad_active' ? 'user' : cue?.gaze_target ?? 'user';
    this.pose.update(now, elapsed, delta, state.reducedMotion ? this.center : pointer, state.reducedMotion, gaze,
      pipeline === 'vad_active', pipeline === 'idle', counterYaw);
    this.updateMorphs(delta, state);
  }

  private updateMorphs(delta: number, state: SceneState) {
    const lip = state.lipSync;
    const speaking = !!lip && (state.pipeline === undefined || state.pipeline === 'speaking');
    const mouthIndex = speaking ? this.index(lip.viseme ? this.rig?.viseme_morphs?.[lip.viseme] : undefined) ?? this.mouth : undefined;
    const energy = speaking && Number.isFinite(lip.energy) ? Math.max(0, Math.min(1, lip.energy)) : 0;
    const k = 1 - Math.exp(-delta * 28);
    for (const index of this.targets.keys()) if (!this.weights.has(index)) this.weights.set(index, 0);
    for (const [index, current] of this.weights) {
      const target = this.targets.get(index) ?? 0;
      const next = current + (target - current) * k;
      if (Math.abs(next) < .002 && !target) this.weights.delete(index);
      else this.weights.set(index, Math.abs(next - target) < .002 ? target : next);
    }
    this.composed.clear();
    for (const [index, weight] of this.weights) this.composed.set(index, weight);
    // PCM 已按声卡播放时刻取样；停播时下一绘制帧直接移除口型，保留情绪表情。
    this.lipDriven = mouthIndex !== undefined && energy > 0;
    if (mouthIndex !== undefined && this.lipDriven) {
      this.composed.set(mouthIndex, (this.composed.get(mouthIndex) ?? 0) + energy);
    }
    this.morphs.update(this.composed);
  }

  private index(morph: string | undefined): number | undefined {
    return morph === undefined ? undefined : this.mesh.morphTargetDictionary?.[morph];
  }
}
