import { CanvasSource, Graphics, Sprite, Texture } from 'pixi.js';
import type { PixelCue, PixelState } from '../../../shared/protocol';
import type { PixelScene } from '../engine/scene';

export type TabletSignal = 'draft' | 'listen' | 'incoming' | 'think' | 'reply';

export interface WorkshopActorsInput {
  cue: PixelCue;
  executionState?: PixelState;
  tabletActive?: boolean;
  tabletSignal?: TabletSignal;
}

export interface OwlWorldPosition {
  id: string;
  x: number;
  y: number;
}

interface Owl {
  sprite: Sprite;
  perch: (typeof PERCHES)[number];
  flight: number;
}

const OWL_LIMIT = 3;
const PERCHES = [{ x: 8, y: 24 }, { x: 27, y: 21 }, { x: 69, y: 25 }];
const RING = { x: 36, y: 26 };
const GEAR = { x: 57, y: 71 };
const AMBER = 0xffa944;
const APPROVAL_PLAQUE = { x: 11.5, y: 74.5, rx: 11, ry: 11.5 };
const APPROVAL_TABLET_RUNES = new Map([
  [0xc9c6d6, 0xd6a470], [0xa9d0e2, 0xffd268], [0x9ff3ea, 0xffe897],
  [0xdcecf2, 0xffe997], [0xf3f1f6, 0xfff8bb], [0xe9fffb, 0xfff8c1],
]);
const CYAN = 0x91e9de;
const GREEN = 0xbcf08d;
const RED = 0xf48062;
const TWO_PI = 2 * Math.PI;
const MACHINE_POSES: Partial<Record<PixelState, string>> = {
  DELEGATING: 'machine_reading',
  READING: 'machine_reading',
  CODING: 'machine_coding',
  WAITING_APPROVAL: 'machine_approval',
};

export function workshopMachineState({ cue, executionState }: WorkshopActorsInput): PixelState {
  if (cue.approval) return 'WAITING_APPROVAL';
  if (cue.pixel_state === 'IDLE' || cue.pixel_state === 'DISCUSSING' || cue.pixel_state === 'VERDICT_SPEAKING') {
    return executionState ?? cue.pixel_state;
  }
  return cue.pixel_state;
}

function pulse(time: number, hz: number): number {
  return 0.5 - 0.5 * Math.cos(time * TWO_PI * hz);
}

function mix(a: number, b: number, amount: number): number {
  return a + (b - a) * amount;
}

function pixel(graphics: Graphics, x: number, y: number, w: number, h: number, color: number, alpha = 1): void {
  graphics.rect(Math.round(x), Math.round(y), w, h).fill({ color, alpha });
}

function approvalTexture(texture: Texture, target: 'tablet' | 'machine'): Texture {
  const { x, y, width, height } = texture.frame;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('像素工坊无法绘制审批图层');
  ctx.drawImage(texture.source.resource, x, y, width, height, 0, 0, width, height);
  const image = ctx.getImageData(0, 0, width, height);
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
    if (target === 'tablet') {
      // 这六种色只用于原图的刻纹，包含浅色笔画与灰蓝外缘。
      const gold = APPROVAL_TABLET_RUNES.get((r << 16) | (g << 8) | b);
      if (gold !== undefined) {
        data[i] = gold >> 16;
        data[i + 1] = (gold >> 8) & 255;
        data[i + 2] = gold & 255;
      }
    } else if (g - r >= 18 && b - r >= 22) {
      const glow = Math.max(0, Math.min(1, (g - 159) / 84));
      data[i] = mix(216, 255, glow);
      data[i + 1] = mix(118, 239, glow);
      data[i + 2] = mix(35, 158, glow);
    } else {
      // 铜牌与机械同帧。只提亮牌面原有的铜色，保留暗线和边框。
      const p = i / 4;
      const plaque = APPROVAL_PLAQUE;
      const radius = ((p % width - plaque.x) / plaque.rx) ** 2
        + ((Math.floor(p / width) - plaque.y) / plaque.ry) ** 2;
      const reflection = Math.max(0, Math.min(1, (1 - radius) * 4)) * Math.max(0, (r - 104) / 151);
      data[i] = r + 65 * reflection;
      data[i + 1] = g + 70 * reflection;
      data[i + 2] = b + 35 * reflection;
    }
  }
  ctx.putImageData(image, 0, 0);
  return new Texture({ source: new CanvasSource({ resource: canvas, scaleMode: 'nearest' }) });
}

export class WorkshopActors {
  private readonly ring: Sprite;
  private readonly gear: Sprite;
  private readonly dialMask: Sprite;
  private readonly dialSweep = new Graphics({ label: 'machine-dial-sweep' });
  private readonly runeMask = new Graphics({ label: 'machine-rune-mask' });
  private readonly accents = new Graphics({ label: 'machine-accents' });
  private readonly tabletLight = new Graphics({ label: 'tablet-light', blendMode: 'add' });
  private readonly tabletTexture: Texture;
  private readonly approvalTabletTexture: Texture;
  private readonly approvalMachineTexture: Texture;
  private readonly air = new Graphics({ label: 'workshop-air' });
  private readonly owlFrames: [Texture, ...Texture[]];
  private readonly flock = new Map<string, Owl>();
  private positions: OwlWorldPosition[] = [];
  private state?: PixelState;
  private signal?: TabletSignal;
  private changedAt = 0;
  private signalAt = 0;
  private lastTime?: number;
  private runeMaskKey?: string;

  constructor(private readonly scene: PixelScene) {
    const { machine, entities, tablet } = scene;
    this.tabletTexture = tablet.texture;
    this.approvalTabletTexture = approvalTexture(tablet.texture, 'tablet');
    this.approvalMachineTexture = approvalTexture(this.frame('machine_approval'), 'machine');
    this.ring = new Sprite({ texture: this.frame('machine_ring'), roundPixels: true });
    this.ring.pivot.set(RING.x, RING.y);
    this.ring.position.set(RING.x, RING.y);
    this.gear = new Sprite({ texture: this.frame('machine_gear'), roundPixels: true });
    this.gear.pivot.set(GEAR.x, GEAR.y);
    this.gear.position.set(GEAR.x, GEAR.y);
    this.dialMask = new Sprite(this.frame('machine_dial_mask'));
    this.dialSweep.mask = this.dialMask;
    this.dialSweep.blendMode = 'add';
    machine.container.addChildAt(this.ring, 1);
    machine.container.addChildAt(this.gear, 2);
    machine.container.addChild(this.dialMask, this.dialSweep, this.runeMask, this.accents);

    this.tabletLight.zIndex = scene.tablet.zIndex + 0.1;
    this.air.zIndex = machine.container.zIndex + 0.1;
    entities.addChild(this.tabletLight, this.air);
    const [perched, ...flying] = machine.atlas.animations.owl ?? [];
    if (!perched) throw new Error('古代机械图集缺少铜枭动画');
    this.owlFrames = [perched, ...flying];
  }

  get owls(): readonly OwlWorldPosition[] {
    return this.positions;
  }

  update(input: WorkshopActorsInput, time: number, reduced: boolean): void {
    const state = workshopMachineState(input);
    const signal = input.tabletSignal ?? (input.tabletActive ? 'think' : undefined);
    if (this.state !== state) {
      this.state = state;
      this.changedAt = time;
    }
    if (this.signal !== signal) {
      this.signal = signal;
      this.signalAt = time;
    }
    const dt = this.lastTime === undefined ? 0 : Math.max(0, time - this.lastTime);
    this.lastTime = time;
    const elapsed = time - this.changedAt;
    this.air.clear();
    this.updateMachine(state, elapsed, reduced);
    const approval = state === 'WAITING_APPROVAL';
    this.updateTablet(signal, time - this.signalAt, approval, reduced);
    this.updateOwls(input.cue.active_subagents, state, time, dt, reduced);
  }

  destroy(): void {
    const { machine, tablet } = this.scene;
    machine.runes.mask = null;
    if (machine.body.texture === this.approvalMachineTexture) machine.body.texture = this.frame('machine_approval');
    tablet.texture = this.tabletTexture;
    this.approvalMachineTexture.destroy(true);
    this.approvalTabletTexture.destroy(true);
    this.dialSweep.mask = null;
    for (const sprite of [this.ring, this.gear, this.dialMask, this.dialSweep, this.runeMask,
      this.accents, this.tabletLight, this.air, ...Array.from(this.flock.values(), owl => owl.sprite)]) {
      sprite.destroy();
    }
    this.flock.clear();
    this.positions = [];
  }

  private frame(name: string): Texture {
    const { textures } = this.scene.machine.atlas;
    if (!textures[name]) throw new Error('古代机械图集缺少帧：' + name);
    return textures[name];
  }

  private updateMachine(state: PixelState, elapsed: number, reduced: boolean): void {
    const { machine } = this.scene;
    const { body, runes } = machine;
    const t = reduced ? 0 : elapsed;
    const pose = MACHINE_POSES[state];
    body.texture = state === 'WAITING_APPROVAL' ? this.approvalMachineTexture : this.frame(pose ?? 'machine_body');
    runes.texture = this.frame((pose ?? 'machine') + '_runes');
    const reveal = state === 'DELEGATING' && !reduced ? Math.min(1, elapsed / 0.9) : 1;
    if (reveal < 1) {
      const y = Math.round((1 - reveal) * body.height);
      this.clipRunes(y, body.height - y);
    } else if (state === 'RUNNING_CMD' && !reduced) {
      this.clipRunes(Math.round((t % 1.15) / 1.15 * 150 - 20), 56);
    } else if (this.runeMaskKey !== undefined) {
      runes.mask = null;
      this.runeMask.clear();
      this.runeMaskKey = undefined;
    }
    runes.tint = CYAN;
    runes.alpha = 0.2;
    body.x = runes.x = 0;
    this.ring.x = RING.x;
    this.ring.visible = !pose;
    this.ring.scale.x = 1;
    this.ring.rotation = 0;
    this.gear.visible = false;
    this.dialSweep.clear();
    this.accents.clear();

    switch (state) {
      case 'IDLE':
        this.turnRing(t, 60);
        runes.alpha = 0.14 + 0.1 * pulse(t, 0.17);
        break;
      case 'DISCUSSING':
        runes.alpha = 0.1;
        pixel(this.accents, 29, 29, 2, 2, CYAN, 0.65);
        break;
      case 'DELEGATING':
        runes.alpha = 0.65;
        if (reveal < 1) this.drawScroll(8 + reveal * 19, 112 + reveal * 18, 1 - reveal * 0.55);
        break;
      case 'READING': {
        runes.alpha = 0.35;
        const y = reduced ? 99 : 74 + (t % 1.55) / 1.55 * 56;
        pixel(this.dialSweep, 0, y - 1, body.width, 3, CYAN, 0.18);
        pixel(this.dialSweep, 0, y, body.width, 1, CYAN, 0.75);
        break;
      }
      case 'CODING': {
        runes.alpha = 0.3 + 0.25 * pulse(t, 2);
        const marks = reduced ? 4 : 1 + Math.floor(t * 7) % 5;
        for (let i = 0; i < marks; i++) {
          pixel(this.accents, 14 + (i % 2) * 3, 123 + i * 1.4, 4 + i % 3, 1, CYAN, 0.64);
        }
        break;
      }
      case 'RUNNING_CMD':
        this.turnRing(t, 1.15);
        this.gear.visible = true;
        this.gear.rotation = t * TWO_PI * 1.7;
        runes.alpha = 0.47 + 0.34 * pulse(t, 1.65);
        break;
      case 'WAITING_APPROVAL':
        runes.tint = AMBER;
        runes.alpha = reduced ? 0.9 : 0.8 + 0.18 * pulse(t, 0.55);
        break;
      case 'CELEBRATE':
        runes.tint = GREEN;
        runes.alpha = reduced ? 0.62 : 0.18 + Math.max(0, 1 - elapsed / 0.85) * 0.77;
        this.drawScroll(18 - Math.min(t, 0.7) * 12, 121, 1);
        if (!reduced) this.drawWheat(elapsed);
        break;
      case 'ERROR_ALERT': {
        const beat = Math.floor(t * 19) % 6;
        const jitter = beat === 1 || beat === 2 ? 1 : beat === 3 ? -1 : 0;
        body.x = runes.x = jitter;
        this.ring.x += jitter;
        runes.tint = RED;
        runes.alpha = reduced ? 0.79 : 0.44 + 0.46 * pulse(t, 1);
        this.drawSmoke(t);
        break;
      }
      case 'VERDICT_SPEAKING':
        this.turnRing(t, 36);
        runes.alpha = 0.16;
        break;
    }
  }

  private clipRunes(y: number, height: number): void {
    const key = y + ':' + height;
    if (this.runeMaskKey === key) return;
    this.runeMaskKey = key;
    const { body, runes } = this.scene.machine;
    this.runeMask.clear().rect(0, y, body.width, height).fill(0xffffff);
    runes.mask = this.runeMask;
  }

  private turnRing(time: number, seconds: number): void {
    // 水平压缩表现进深方向的转动，接缝处的支座仍留在原位。
    const turn = time / seconds * TWO_PI;
    this.ring.scale.x = 0.7 + 0.3 * Math.abs(Math.cos(turn));
    this.ring.rotation = Math.sin(turn) * 0.055;
  }

  private drawScroll(x: number, y: number, alpha: number): void {
    pixel(this.accents, x, y, 13, 4, 0x704235, alpha);
    pixel(this.accents, x + 1, y + 1, 11, 2, 0xf2cb88, alpha);
    pixel(this.accents, x + 9, y, 2, 4, 0xcf8757, alpha);
  }

  private drawSmoke(time: number): void {
    const { x, y } = this.scene.machine.container.position;
    const puffs = [0.12, 0.48, 0.76];
    for (const [i, phase] of puffs.entries()) {
      const life = (time * 0.75 + phase) % 1;
      const cx = x + RING.x + Math.sin(life * 4 + i) * life * 9;
      const cy = y + 16 - life * 30;
      const size = 2 + Math.floor(life * 5);
      pixel(this.air, cx, cy, size + 2, size - 1, 0x74666a, (1 - life) * 0.6);
      pixel(this.air, cx + 1, cy - 1, size, 2, 0xb1a19a, (1 - life) * 0.48);
    }
  }

  private drawWheat(time: number): void {
    for (let i = 0; i < 5; i++) {
      const life = (time - i * 0.12) / 1.48;
      if (life < 0 || life >= 1) continue;
      const x = 46 + i * 8 + life * (23 + i * 7);
      const y = 91 + Math.sin(i * 0.8 + life * 4) * 5 + life * (31 + i * 9);
      pixel(this.air, x, y, 1, 3, 0xd79544, 1 - life);
      pixel(this.air, x + 1, y - 1, 2, 2, 0xffd482, 1 - life);
    }
  }

  private updateTablet(signal: TabletSignal | undefined, elapsed: number, approval: boolean, reduced: boolean): void {
    const light = this.tabletLight;
    light.clear();
    const { tablet } = this.scene;
    tablet.texture = approval ? this.approvalTabletTexture : this.tabletTexture;
    if (approval) return;
    const { x, y } = tablet.position;
    const t = reduced ? 0 : elapsed;
    const strength = signal === 'listen' ? 0.2 + 0.32 * pulse(t, 0.7) : signal === 'draft' ? 0.14 : signal ? 0.48 : 0.12;
    for (let row = 0; row < 3; row++) {
      const sy = y + 27 + row * 6;
      pixel(light, x + 12, sy, 5, 2, CYAN, strength);
      pixel(light, x + 17, sy + 2, 4, 2, CYAN, strength);
      pixel(light, x + 21, sy, 4, 2, CYAN, strength);
    }
    if (reduced || (signal !== 'incoming' && signal !== 'reply')) return;
    const phase = signal === 'incoming' ? Math.min(1, elapsed / 0.6) : (elapsed / 0.94) % 1;
    for (let i = 0; i < 3; i++) {
      const along = Math.floor(phase * 7 - i) / 6;
      if (along < 0 || along >= 1) continue;
      const distance = signal === 'incoming' ? along : 1 - along;
      pixel(light, mix(x - 43, x + 17, distance), mix(y - 18, y + 31, distance), 2, 1, CYAN, 0.7 - i * 0.17);
    }
  }

  private updateOwls(ids: string[], state: PixelState, time: number, dt: number, reduced: boolean): void {
    const wanted = new Set(ids.slice(0, OWL_LIMIT));
    for (const [id, owl] of this.flock) {
      owl.flight = wanted.has(id)
        ? reduced ? 1 : Math.min(1, owl.flight + dt / 0.78)
        : reduced ? 0 : Math.max(0, owl.flight - dt / 0.66);
      if (!wanted.has(id) && owl.flight === 0) {
        owl.sprite.destroy();
        this.flock.delete(id);
      }
    }
    for (const id of wanted) {
      if (this.flock.has(id) || this.flock.size === OWL_LIMIT) continue;
      const occupied = new Set(Array.from(this.flock.values(), owl => owl.perch));
      const perch = PERCHES.find(position => !occupied.has(position))!;
      const sprite = new Sprite({ texture: this.owlFrames[0], label: 'workshop-owl', roundPixels: true });
      sprite.anchor.set(0.5, 1);
      sprite.zIndex = this.scene.machine.container.zIndex + 1;
      this.scene.entities.addChild(sprite);
      this.flock.set(id, { sprite, perch, flight: reduced ? 1 : 0 });
    }

    this.positions = [];
    const origin = this.scene.machine.container.position;
    const working = state === 'DELEGATING' || state === 'READING' || state === 'CODING' || state === 'RUNNING_CMD';
    for (const [id, { sprite, perch, flight }] of this.flock) {
      const slot = PERCHES.indexOf(perch);
      const x = Math.round(origin.x + mix(RING.x, perch.x, flight));
      const y = Math.round(origin.y + mix(RING.y + 5, perch.y, flight) - Math.sin(flight * Math.PI) * 17);
      const wing = reduced || (flight === 1 && (!working || (time + slot * 0.48) % 2.7 > 0.48))
        ? 0 : Math.floor(time * 10 + slot) % this.owlFrames.length;
      sprite.texture = this.owlFrames[wing]!;
      sprite.position.set(x, y);
      if (wanted.has(id)) this.positions.push({ id, x, y });
    }
  }
}
