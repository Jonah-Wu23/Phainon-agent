import { BufferImageSource, Container, Graphics, Texture } from 'pixi.js';
import { ColorMapFilter } from 'pixi-filters';
import type { PhainonTimeline, TimelineId } from '../../../shared/protocol';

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
  night: [0.94, 0.97, 1.09, 0.86],
} as const;

const LUT_SIZE = 32;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const channelByte = (value: number) => Math.round(255 * clamp(value));
const mix = (from: number, to: number, weight: number) => from + (to - from) * weight;

function writeRoomLut(pixels: Uint8Array, timeline: PhainonTimeline, period: DayPeriod) {
  const [red, green, blue, brightness] = DAY_LIGHT[period];
  const scorched = timeline === 'v36_khaslana';
  for (let y = 0; y < LUT_SIZE; y++) {
    for (let z = 0; z < LUT_SIZE; z++) {
      for (let x = 0; x < LUT_SIZE; x++) {
        const r = x / (LUT_SIZE - 1), g = y / (LUT_SIZE - 1), b = z / (LUT_SIZE - 1);
        // 保留符文青，附近的冷色平滑过渡回环境色。
        const cyan = Math.min(g, b);
        const rune = clamp((cyan - r) * (LUT_SIZE - 1)) * clamp((cyan - 0.65) * 12);
        const luma = r * 0.213 + g * 0.715 + b * 0.072;
        const soot = scorched ? clamp(0.23 + (r - b) * 1.15) : 0;
        const baseR = scorched ? 0.82 * mix(r, luma * 0.60, soot) : r;
        const baseG = scorched ? 0.75 * mix(g, luma * 0.51, soot) : g;
        const baseB = scorched ? 0.77 * mix(b, luma * 0.48, soot) : b;
        const index = ((y * LUT_SIZE + z) * LUT_SIZE + x) * 4;
        pixels[index] = channelByte(mix(baseR * red * brightness, r, rune));
        pixels[index + 1] = channelByte(mix(baseG * green * brightness, g, rune));
        pixels[index + 2] = channelByte(mix(baseB * blue * brightness, b, rune));
        pixels[index + 3] = 255;
      }
    }
  }
}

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

  constructor(private readonly container: Container, entities: Container) {
    this.filter.enabled = false;
    container.filters = [...(container.filters ?? []), this.filter];

    // 书桌油灯在房间逻辑坐标内，暖光沿桌面铺开。
    this.lamp.position.set(103, 171);
    this.lamp.zIndex = 183;
    this.lamp.visible = false;
    const spill = new Graphics()
      .poly([-7, -3, 6, -3, 13, 1, 19, 8, 14, 12, -22, 12, -27, 8, -19, 4])
      .fill({ color: 0xff9c39, alpha: 0.23 })
      .poly([-5, 0, 5, 0, 10, 4, 13, 8, 7, 10, -14, 10, -19, 7, -10, 4])
      .fill({ color: 0xffbc5a, alpha: 0.30 })
      .rect(-5, 2, 11, 4).fill({ color: 0xffe39a, alpha: 0.33 });
    spill.blendMode = 'add';
    this.flame.poly([-1, 1, -2, -1, -1, -1, -1, -3, 0, -4, 0, -2, 1, -2, 2, 0, 1, 1])
      .fill(0xffb648).rect(0, -1, 1, 2).fill(0xfff1b8);
    this.lamp.addChild(spill, this.flame);
    entities.addChild(this.lamp);
  }

  update(timeline: TimelineId, period: DayPeriod, dtSeconds: number, reduced: boolean) {
    const era = timeline === 'v36_khaslana' ? timeline : 'pre34';
    const profile = era + ':' + period;
    if (profile !== this.profile) {
      this.profile = profile;
      this.filter.enabled = era !== 'pre34' || period !== 'noon';
      if (this.filter.enabled) {
        writeRoomLut(this.pixels, era, period);
        this.source.update();
      }
      this.lamp.visible = period === 'night';
    }
    if (this.lamp.visible) {
      if (!reduced) this.lampTime += dtSeconds;
      this.flame.alpha = reduced ? 1 : 0.94 + 0.06 * Math.cos(this.lampTime * 5);
    }
  }

  destroy() {
    this.container.filters = this.container.filters?.filter(filter => filter !== this.filter) ?? [];
    this.lamp.destroy({ children: true });
    this.filter.destroy();
    this.source.destroy();
  }
}
