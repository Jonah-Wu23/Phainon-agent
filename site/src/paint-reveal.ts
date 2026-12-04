import type { BrushReport, BrushRequest } from './brush.worker';
import type { Art } from './artworks';
import { coverCrop, facePoint } from './artworks';
import { reducedMotion } from './utils';

export interface RevealOptions {
  duration?: number;
  onStart?: () => void;
}

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  canvas.className = 'paint-brush paint-brush--live';
  Object.assign(canvas.style, {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    zIndex: '5',
    pointerEvents: 'none',
  });
  return canvas;
}

export async function paintReveal(container: HTMLElement, image: HTMLImageElement, art: Art, options: RevealOptions = {}) {
  if (reducedMotion()) {
    options.onStart?.();
    return;
  }
  const rect = container.getBoundingClientRect();
  if (!rect.width || !rect.height || !image.naturalWidth) return;
  if (!('transferControlToOffscreen' in HTMLCanvasElement.prototype)) {
    options.onStart?.();
    return;
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const canvas = makeCanvas(rect.width * dpr, rect.height * dpr);
  container.append(canvas);
  options.onStart?.();

  const crop = coverCrop(art, rect.width, rect.height, image.naturalWidth, image.naturalHeight);
  const focus = facePoint(art, crop, rect.width, rect.height);
  const duration = options.duration ?? 2400;

  let worker: Worker | undefined;
  let fallback = 0;
  let settled = false;
  const clean = () => {
    if (settled) return;
    settled = true;
    window.clearTimeout(fallback);
    worker?.terminate();
    canvas.remove();
  };

  try {
    const bitmap = await createImageBitmap(image);
    const offscreen = canvas.transferControlToOffscreen();
    worker = new Worker(new URL('./brush.worker.ts', import.meta.url), { type: 'module' });
    const request: BrushRequest = {
      canvas: offscreen,
      direction: 'painting',
      picture: bitmap,
      crop,
      width: rect.width,
      height: rect.height,
      fx: focus.x,
      fy: focus.y,
      duration,
    };
    worker.postMessage(request, [offscreen, bitmap]);
    worker.addEventListener('message', ({ data }: MessageEvent<BrushReport>) => {
      if (data.type === 'end') clean();
    });
    worker.addEventListener('error', clean);
    fallback = window.setTimeout(clean, duration + 1800);
  } catch {
    clean();
  }
}

export async function loadImage(src: string) {
  const image = new Image();
  image.decoding = 'async';
  image.src = src;
  await image.decode();
  return image;
}
