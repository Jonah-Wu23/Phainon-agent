import { invoke } from '@tauri-apps/api/core';
import type { PhainonTimeline, TimelineId } from '../../shared/protocol';

export interface Artwork {
  file: string; title: string; fx: number; fy: number; inset?: number; bottom?: number;
  eyes?: readonly [left: number, right: number];
  alternateFor?: 'compact' | 'narrow' | 'strip';
  phone?: { zoom: number; top: number };
  stripX?: number;
  stripY?: number;
  stripZoom?: number;
  reachingHand?: true;
}
export interface Crop { x: number; y: number; width: number; height: number; extend?: true }
export interface Frame { image: HTMLImageElement; art: Artwork; index: number; count: number; timeline: TimelineId }
export const FADE = 120;
export const BLEED = 40;
export const NARROW_FADE = 26;
export const NARROW_BLEED = 12;
const DARK_EYES = [.400, .680] as const;
export type ArtworkLayout = 'wide' | 'compact' | 'narrow' | 'strip';
const STRIP_ASPECT = 2.1;
const EYE_GUTTER = 16;

// 水晶剑原图宽高比为 2:1，保住两眼需要同时容纳笔触和两端空隙。
export function artworkLayout(width: number, height: number, narrow: boolean): ArtworkLayout {
  if (narrow) return width > STRIP_ASPECT * height ? 'strip' : 'narrow';
  const needed = FADE + EYE_GUTTER * 2 + 2 * height * (DARK_EYES[1] - DARK_EYES[0]);
  return width > 0 && width < needed ? 'compact' : 'wide';
}

const paintings: Record<PhainonTimeline, Artwork[]> = {
  pre34: [
    { file: '精选15/05_官方CG_麦田持书.jpg', title: '麦田午睡', fx: .40, fy: .34 },
    { file: '屏幕截图 2025-06-29 154057.png', title: '云崖的风', fx: .62, fy: .40 },
    { file: '屏幕截图 2025-06-29 154352.png', title: '向着日出', fx: .50, fy: .42 },
    { file: '3F_3F3F3F_3F.webp', title: '金色麦芒', fx: .45, fy: .30, inset: .04 },
    { file: '精选15/01_ANAN封面完整版_便装白衣.jpg', title: '溪畔白衣', fx: .70, fy: .23, alternateFor: 'narrow', phone: { zoom: 1.14, top: .037 } },
    { file: 'ANAN/微信图片_20260206025456_352_111.png', title: '废墟与晴光', fx: .50, fy: .42 },
    { file: '精选15/02_官方KV_持剑主视觉.jpg', title: '持剑的晴空', fx: .52, fy: .34 },
    { file: '精选15/06_官方插画_捧礼盒微笑.png', title: '捧礼微笑', fx: .46, fy: .32 },
    { file: '精选15/07_官方节庆插画_弹吉他.jpeg', title: '篝火边的琴', fx: .72, fy: .36, alternateFor: 'strip', stripX: .693, stripY: .208, stripZoom: 1.32 },
  ],
  v36_khaslana: [
    { file: '精选15/10_官方千星纪游_异瞳与水晶剑.png', title: '异瞳与水晶剑', fx: .55, fy: .63, eyes: DARK_EYES },
    { file: '屏幕截图 2025-07-25 192046.png', title: '好久不见，搭档', fx: .52, fy: .30, bottom: .91 },
    { file: '屏幕截图 2025-07-25 191359.png', title: '赤焰之翼', fx: .45, fy: .40 },
    { file: '屏幕截图 2025-07-25 192338.png', title: '破晓的星爆', fx: .50, fy: .30 },
    { file: '精选15/11_游戏CG_金瞳胸像.jpg', title: '熔金的瞳', fx: .42, fy: .30 },
    { file: '精选15/12_神形态全身_金翼光矛.png', title: '金翼光矛', fx: .55, fy: .35, alternateFor: 'strip', stripX: .654, stripY: .337, stripZoom: 1.30 },
    { file: '精选15/13_神形态变身_金光展开.png', title: '金光展开', fx: .50, fy: .45 },
    { file: '精选15/14_变身后_黑金铠甲伸手.png', title: '伸出的手', fx: .668, fy: .36, eyes: [.615, .729], alternateFor: 'compact', phone: { zoom: 1.22, top: 0 }, reachingHand: true },
  ],
};

export async function listPaintings(custom = false) {
  const listed = await invoke<string[]>('list_backdrops');
  const files = new Set(listed);
  const familiar = Object.values(paintings).flat().filter(art => files.has(art.file)).length >= 2;
  const onlyFile = listed.length === 1 ? listed[0] : undefined;
  return (timeline: PhainonTimeline, layout: ArtworkLayout): Artwork[] => {
    if (onlyFile) return [paintings[timeline].find(art => art.file === onlyFile) ?? { file: onlyFile, title: onlyFile, fx: .5, fy: .42 }];
    const list = paintings[timeline].filter(art => files.has(art.file) || (!custom && familiar && art.file.includes('/')));
    if (custom) for (const file of listed) {
      if (!list.some(art => art.file === file)) list.push({ file, title: file.split('/').at(-1) ?? file, fx: .5, fy: .42 });
    }
    const preferred = (art: Artwork) => art.alternateFor === layout || (layout === 'narrow' && art.alternateFor === 'compact');
    return [...list.filter(preferred), ...list.filter(art => !preferred(art))];
  };
}

export function artworkUrl(file: string) {
  const origin = navigator.userAgent.includes('Windows') ? 'http://phainon-asset.localhost' : 'phainon-asset://localhost';
  return origin + '/backdrops/' + file.split('/').map(encodeURIComponent).join('/');
}

export async function decodeArtwork(art: Artwork) {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.src = artworkUrl(art.file);
  await image.decode();
  return image;
}

export function frameCrop({ art, image }: Frame, w: number, h: number, narrow: boolean): Crop {
  const inset = art.inset ?? 0;
  const bottom = art.bottom ?? 1 - inset;
  const sw = image.naturalWidth;
  const sh = image.naturalHeight;
  const layout = artworkLayout(w, h, narrow);
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
  if (layout === 'wide' && art.reachingHand) {
    const tip = -.2 * BLEED;
    const width = (.86 * w - tip) / (art.fx - .0805);
    const height = width * sh / sw;
    return { x: tip - .0805 * width, y: .315 * h - art.fy * height, width, height, extend: true };
  }
  const phone = layout === 'narrow' ? art.phone : undefined;
  const strip = layout === 'strip';
  const scale = Math.max(w / (sw * (1 - 2 * inset)), h / (sh * (bottom - inset))) * (strip ? art.stripZoom ?? 1 : phone?.zoom ?? 1);
  const width = sw * scale;
  const height = sh * scale;
  let left = w - width * (1 - inset);
  let right = -width * inset;
  let preferredX = strip && art.stripX !== undefined ? w * .60 - width * art.stripX : w * .5 - width * art.fx;
  if (!narrow && art.eyes) {
    const [eyeLeft, eyeRight] = art.eyes;
    const min = Math.max(left, FADE + EYE_GUTTER - eyeLeft * width);
    const max = Math.min(right, w - EYE_GUTTER - eyeRight * width);
    if (min <= max) {
      left = min;
      right = max;
      preferredX = (w + FADE - (eyeLeft + eyeRight) * width) / 2;
    }
  }
  const x = clamp(preferredX, left, right);
  const preferredY = strip
    ? (h - NARROW_FADE) / 2 - height * (art.stripY ?? art.fy)
    : narrow ? -height * (phone?.top ?? inset) : h * .42 - height * art.fy;
  const y = clamp(preferredY, h - height * bottom, -height * inset);
  return { x, y, width, height };
}

export function handFrameY(crop: Crop, sourceY: number, h: number) {
  // 保留脸与指尖的纵向比例，把上下的光影铺到画面边缘。
  const top = Math.max(0, crop.y) * Math.max(0, 1 - sourceY / .30) ** 2;
  const bottom = Math.max(0, h - crop.y - crop.height) * Math.max(0, (sourceY - .56) / .44) ** 1.65;
  return crop.y + sourceY * crop.height - top + bottom;
}

export function composeArtwork(frame: Frame, crop: Crop, w: number, h: number, bleed = 0): OffscreenCanvas | undefined {
  if (!crop.extend) return;
  const { image } = frame;
  const { x, width } = crop;
  const output = new OffscreenCanvas(Math.ceil(w) + bleed, Math.ceil(h));
  const ctx = output.getContext('2d')!;
  const sourceHeight = image.naturalHeight;
  const plate = new OffscreenCanvas(output.width, sourceHeight);
  const plateCtx = plate.getContext('2d')!;
  plateCtx.imageSmoothingQuality = 'high';
  plateCtx.drawImage(image, x + bleed, 0, width, sourceHeight);
  const slices = Math.ceil(output.height / 4);
  let top = Math.round(handFrameY(crop, 0, h));
  for (let i = 1; i <= slices; i++) {
    const bottom = Math.round(handFrameY(crop, i / slices, h));
    if (bottom > 0 && top < h && bottom > top) {
      ctx.drawImage(plate, 0, (i - 1) * sourceHeight / slices, plate.width, sourceHeight / slices,
        0, top, output.width, bottom - top);
    }
    top = bottom;
  }
  // 让光晕回到铠甲的暖色，保留原画的纹理与亮部细节。
  const gold = ctx.createLinearGradient(0, 0, 0, h);
  gold.addColorStop(0, '#805a3282');
  gold.addColorStop(.26, '#805a3200');
  gold.addColorStop(.64, '#805a3200');
  gold.addColorStop(1, '#805a3260');
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = gold;
  ctx.fillRect(0, 0, output.width, output.height);
  return output;
}


export function seeded(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
