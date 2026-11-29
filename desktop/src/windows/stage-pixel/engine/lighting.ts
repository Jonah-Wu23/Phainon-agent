import { BufferImageSource, Container, Graphics, Texture } from 'pixi.js';
import { ColorMapFilter } from 'pixi-filters';
import type { PhainonTimeline, TimelineId } from '../../../shared/protocol';
import type { PixelScene } from './scene';

export type DayPeriod = 'dawn' | 'noon' | 'afternoon' | 'dusk' | 'night';

export function periodAt(date: Date): DayPeriod {
  const hour = date.getHours();
  if (hour < 6 || hour >= 20) return 'night';
  if (hour < 11) return 'dawn';
  if (hour < 14) return 'noon';
  if (hour < 17) return 'afternoon';
  return 'dusk';
}

// 外光信笺的 RGB 乘数与亮度，窗景与窗光的形状和颜色由图集提供。
const DAY_LIGHT = {
  dawn: [1, 1, 1.04, 1],
  noon: [1, 1, 1, 1],
  afternoon: [1.03, 1.01, 0.96, 1],
  dusk: [1.07, 1, 0.89, 0.92],
  night: [0.89, 0.99, 1.18, 0.63],
} as const;

const LUT_SIZE = 32;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const channelByte = (value: number) => Math.round(255 * clamp(value));
const mix = (from: number, to: number, weight: number) => from + (to - from) * weight;
const tint = (r: number, g: number, b: number) => (channelByte(r) << 16) | (channelByte(g) << 8) | channelByte(b);

function writeRoomLut(pixels: Uint8Array, timeline: PhainonTimeline, period: DayPeriod) {
  const [red, green, blue, brightness] = DAY_LIGHT[period];
  const scorched = timeline === 'v36_khaslana';
  for (let y = 0; y < LUT_SIZE; y++) {
    for (let z = 0; z < LUT_SIZE; z++) {
      for (let x = 0; x < LUT_SIZE; x++) {
        const r = x / (LUT_SIZE - 1), g = y / (LUT_SIZE - 1), b = z / (LUT_SIZE - 1);
        const luma = r * 0.213 + g * 0.715 + b * 0.072;
        const soot = scorched ? clamp(0.43 + (r - b) * 0.85 - luma * 0.16) : 0;
        const index = ((y * LUT_SIZE + z) * LUT_SIZE + x) * 4;
        pixels[index] = channelByte(mix(r, luma * 0.53, soot) * red * brightness);
        pixels[index + 1] = channelByte(mix(g, luma * 0.54, soot) * green * brightness);
        pixels[index + 2] = channelByte(mix(b, luma * 0.60, soot) * blue * brightness);
        pixels[index + 3] = 255;
      }
    }
  }
}

const OIL_LAMP = { x: 103, y: 171 };
const NIGHT_ACTOR = [0.66, 0.72, 0.85] as const;

export class RoomLighting {
  private readonly pixels = new Uint8Array(LUT_SIZE ** 3 * 4);
  private readonly source = new BufferImageSource({
    resource: this.pixels, width: LUT_SIZE ** 2, height: LUT_SIZE, format: 'rgba8unorm',
  });
  private readonly filter = new ColorMapFilter({ colorMap: new Texture({ source: this.source }) });
  private readonly lamp = new Container({ label: 'night-lamp' });
  private readonly flame = new Graphics();
  private profile = '';
  private lampTime = 0;

  constructor(private readonly scene: PixelScene) {
    this.filter.enabled = false;
    scene.roomLayer.filters = [this.filter];

    // 书桌油灯在房间逻辑坐标内，暖光沿桌面铺开。
    this.lamp.position.copyFrom(OIL_LAMP);
    this.lamp.zIndex = 210;
    this.lamp.visible = false;
    const spill = new Graphics()
      .poly([-32, -11, -22, -18, -7, -21, 14, -12, 24, 0, 22, 11, 13, 15, -28, 15, -34, 9])
      .fill({ color: 0xf8a454, alpha: 0.15 })
      .poly([-24, -5, -14, -12, 8, -11, 16, -5, 17, 8, 10, 12, -22, 12, -29, 7])
      .fill({ color: 0xffae55, alpha: 0.23 })
      .poly([-18, 3, -8, -4, 7, -4, 13, 3, 10, 9, -16, 9, -23, 6])
      .fill({ color: 0xffcc75, alpha: 0.31 });
    spill.blendMode = 'add';
    this.flame.poly([-1, 1, -2, -1, -1, -1, -1, -3, 0, -4, 0, -2, 1, -2, 2, 0, 1, 1])
      .fill(0xffb648).rect(0, -1, 1, 2).fill(0xfff1b8);
    this.lamp.addChild(spill, this.flame);
    scene.entities.addChild(this.lamp);
  }

  update(timeline: TimelineId, period: DayPeriod, dtSeconds: number, reduced: boolean) {
    const era = timeline === 'v36_khaslana' ? timeline : 'pre34';
    const profile = era + ':' + period;
    if (profile !== this.profile) {
      this.profile = profile;
      const scorched = era === 'v36_khaslana';
      const [r, g, b, level] = DAY_LIGHT[period];
      const ash = scorched ? 0.72 : 1;
      const ambient = tint(r * level * ash, g * level * ash, b * level * ash);
      for (const surface of this.scene.furnishings) surface.tint = ambient;
      const actor = scorched ? 0xe6e7ed : period === 'night' ? tint(...NIGHT_ACTOR) : 0xffffff;
      this.scene.character.tint = this.scene.chimera.tint = actor;
      this.scene.machine.container.tint = actor;
      this.filter.enabled = scorched || period !== 'noon';
      if (this.filter.enabled) {
        writeRoomLut(this.pixels, era, period);
        this.source.update();
      }
      this.lamp.visible = !scorched && period === 'night';
    }
    if (this.lamp.visible) {
      if (!reduced) this.lampTime += dtSeconds;
      this.flame.alpha = reduced ? 1 : 0.94 + 0.06 * Math.cos(this.lampTime * 5);
      const { character } = this.scene;
      const face = character.y - character.texture.height * (character.anchor.y - 0.27);
      const falloff = 1 - clamp(Math.hypot(character.x - OIL_LAMP.x, face - OIL_LAMP.y) / 38);
      const warm = falloff * falloff;
      character.tint = tint(mix(NIGHT_ACTOR[0], 1, warm), mix(NIGHT_ACTOR[1], 0.88, warm), NIGHT_ACTOR[2]);
    }
  }

  destroy() {
    this.scene.roomLayer.filters = [];
    this.lamp.destroy({ children: true });
    this.filter.destroy();
    this.source.destroy();
  }
}
