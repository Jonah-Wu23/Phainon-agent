import { seeded } from './utils';

const sourceWidth = 960;
const sourceHeight = 1080;
// 工坊片段按 4× 最近邻采集；40 是采集时留在左缘的旧毛边宽度。
const captureScale = 4;
const bakedFringe = 40;
const seed = 14723;

interface Band { start: number; length: number; inset: number }

function walk(length: number, cell: number, min: number, max: number): Band[] {
  const random = seeded(seed);
  const bands: Band[] = [];
  let position = 0;
  let inset = min + cell * (1 + Math.floor(random() * 3));
  while (position < length) {
    const size = Math.min(cell * (1 + Math.floor(random() * 4)), length - position);
    bands.push({ start: position, length: size, inset });
    position += size;
    const turn = random();
    if (turn < .07) inset = max;
    else if (turn < .15) inset = min;
    else if (turn < .36) inset -= cell * (1 + Math.floor(random() * 2));
    else if (turn < .54) continue;
    else inset += cell * (1 + Math.floor(random() * 2));
    inset = Math.max(min, Math.min(max, inset));
  }
  return bands;
}

function drawLeftMask(ctx: CanvasRenderingContext2D, width: number, dpr: number, bands: Band[]) {
  let top = 0;
  for (const band of bands) {
    const bottom = Math.round((band.start + band.length) * dpr);
    const left = Math.round(band.inset * dpr);
    ctx.fillRect(left, top, width - left, bottom - top);
    top = bottom;
  }
}

function drawBottomMask(ctx: CanvasRenderingContext2D, height: number, dpr: number, bands: Band[]) {
  let left = 0;
  for (const band of bands) {
    const right = Math.round((band.start + band.length) * dpr);
    const cut = Math.round((height - band.inset) * dpr);
    ctx.fillRect(left, 0, right - left, cut);
    left = right;
  }
}

export function paintPixelTear(videos: HTMLVideoElement[], width: number, height: number, narrow: boolean) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cover = Math.max(width / sourceWidth, height / sourceHeight);
  const cell = Math.max(1, Math.floor(cover * captureScale));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  const ctx = canvas.getContext('2d')!;
  // 所有边界落在整数设备像素上，遮罩只有 0/255 两种 alpha。
  ctx.fillStyle = '#000';
  if (narrow) {
    const min = Math.ceil(12 * cover / cell) * cell;
    const bands = walk(width, cell, min, min + cell * 8);
    drawBottomMask(ctx, canvas.height, dpr, bands);
  } else {
    const min = Math.ceil(bakedFringe * cover / cell) * cell;
    const spread = Math.max(4, Math.min(10, Math.round(width * .025 / cell)));
    const bands = walk(height, cell, min, min + cell * spread);
    drawLeftMask(ctx, canvas.width, dpr, bands);
  }
  const image = canvas.toDataURL('image/png');
  for (const video of videos) {
    video.style.setProperty('mask-image', 'url("' + image + '")');
    video.style.setProperty('-webkit-mask-image', 'url("' + image + '")');
    video.style.setProperty('mask-size', '100% 100%');
    video.style.setProperty('-webkit-mask-size', '100% 100%');
    video.style.setProperty('mask-position', '0 0');
    video.style.setProperty('-webkit-mask-position', '0 0');
    video.style.setProperty('mask-repeat', 'no-repeat');
    video.style.setProperty('-webkit-mask-repeat', 'no-repeat');
  }
}
