import { Sprite, type Texture } from 'pixi.js';
import type { PixelState } from '../../../shared/protocol';
import { animationFrame, frame, type PixelScene } from '../engine/scene';
import { workshopMachineState, type AssistantRig, type WorkshopActorsInput, type OwlWorldPosition } from './workshop';

const states = ['IDLE', 'DISCUSSING', 'DELEGATING', 'READING', 'CODING', 'RUNNING_CMD',
  'WAITING_APPROVAL', 'ERROR_ALERT', 'CELEBRATE', 'VERDICT_SPEAKING'] as const satisfies readonly PixelState[];

export class AtlasActors implements AssistantRig {
  private readonly boardClips = new Map<PixelState, Texture[]>();
  private readonly helpers: Texture[][];
  private readonly flock = new Map<string, Sprite>();
  private readonly document: Sprite;
  private positions: OwlWorldPosition[] = [];
  private state?: PixelState;
  private changedAt = 0;

  constructor(private readonly scene: PixelScene) {
    const { atlas } = scene.machine;
    for (const state of states) {
      this.boardClips.set(state, this.clip('assistant_' + state.toLowerCase()));
    }
    this.helpers = scene.room.assistant.perches!.map((_, index) => this.clip('helper_' + index));
    this.document = new Sprite(frame(atlas, 'decree'));
    this.document.anchor.set(0.5, 1);
    this.document.position.set(scene.tablet.x + 9, scene.tablet.y + 4);
    this.document.zIndex = scene.tablet.zIndex + 1;
    this.document.visible = false;
    scene.entities.addChild(this.document);
  }

  private clip(name: string) {
    const clip = this.scene.machine.atlas.animations[name];
    if (!clip?.length) throw new Error(`工坊助手图集缺少动画：${name}`);
    return clip;
  }

  get owls(): readonly OwlWorldPosition[] { return this.positions; }

  hotspots() { return this.scene.room.hotspots; }

  update(input: WorkshopActorsInput, time: number, reduced: boolean) {
    const state = workshopMachineState(input);
    if (this.state !== state) {
      this.state = state;
      this.changedAt = time;
    }
    const elapsed = reduced ? 0 : time - this.changedAt;
    const { body } = this.scene.machine;
    const clip = this.boardClips.get(state)!;
    body.texture = animationFrame(clip, elapsed, 3)!;
    this.document.visible = state === 'WAITING_APPROVAL';
    this.document.alpha = 0.86 + 0.14 * Math.cos(elapsed * 6);
    const perches = this.scene.room.assistant.perches!;
    const active = input.cue.active_subagents.slice(0, perches.length);
    for (const [id, bird] of this.flock) {
      if (active.includes(id)) continue;
      bird.destroy();
      this.flock.delete(id);
    }
    this.positions = active.map((id, index) => {
      const frames = this.helpers[index]!;
      let bird = this.flock.get(id);
      if (!bird) {
        bird = new Sprite({ texture: frames[0], roundPixels: true });
        bird.anchor.set(0.5, 1);
        this.scene.entities.addChild(bird);
        this.flock.set(id, bird);
      }
      const perch = perches[index]!;
      const phase = reduced ? 0 : (time + index * 1.3) % 5 / 5;
      const x = Math.round(perch.x - 52 * Math.sin(phase * Math.PI));
      const y = Math.round(perch.y + 22 * Math.sin(phase * 2 * Math.PI) - 9 * Math.sin(phase * Math.PI));
      bird.texture = animationFrame(frames, time, 8)!;
      bird.position.set(x, y);
      bird.scale.x = phase > 0.5 ? 1 : -1;
      bird.zIndex = this.scene.machine.container.zIndex + 1;
      return { id, x, y };
    });
  }

  destroy() {
    this.document.destroy();
    for (const bird of this.flock.values()) bird.destroy();
  }
}
