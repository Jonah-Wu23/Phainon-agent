import type { Crop } from './artworks';

export type Direction = 'ember' | 'daybreak' | 'painting';
type BrushSurface = { canvas: OffscreenCanvas; duration: number };
export type BrushRequest = BrushSurface & (
  { direction: 'painting'; picture: ImageBitmap; crop: Crop; width: number; height: number; fx: number; fy: number }
  | { direction: 'ember' | 'daybreak'; narrow: boolean }
);
export interface BrushFrame { type: 'frame'; elapsed: number }
export type BrushReport = { type: 'ready'; generationMs: number; timeOrigin: number }
  | { type: 'frame'; elapsed: number; settled: boolean }
  | { type: 'end'; lastFrameAt: number; frameDrawMs: number[]; rafIntervalsMs: number[] };

type Mark = [x: number, y: number, rx: number, ry: number, skew: number];
const PASSES = [[14, 0], [7, 29], [3.5, 25]] as const;
const EXPOSURE = {
  ember: { base: '40 36 48', edge: '240 178 63' },
  daybreak: { base: '244 239 227', edge: '165 205 225' },
};

const send = (message: BrushReport) => (self as unknown as { postMessage(message: BrushReport): void }).postMessage(message);

function smooth(t: number) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

function drawExposure(ctx: OffscreenCanvasRenderingContext2D, direction: 'ember' | 'daybreak', narrow: boolean, t: number) {
  const { width: w, height: h } = ctx.canvas;
  const { base, edge } = EXPOSURE[direction];
  const opacity = smooth(t / .48) * (1 - smooth((t - .52) / .48));
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgb(' + base + ' / ' + opacity + ')';
  ctx.fillRect(0, 0, w, h);
  const extent = narrow ? h : w;
  const travel = Math.min(t * 2, 1) * extent;
  const front = narrow ? travel : w - travel;
  const spread = extent * .44;
  const glow = narrow ? ctx.createLinearGradient(0, front - spread, 0, front + spread)
    : ctx.createLinearGradient(front - spread, 0, front + spread, 0);
  glow.addColorStop(0, 'rgb(' + edge + ' / 0)');
  const glowOpacity = .48 * opacity * (1 - .6 * opacity) * (1 - smooth((t - .46) / .18));
  glow.addColorStop(.5, 'rgb(' + edge + ' / ' + glowOpacity + ')');
  glow.addColorStop(1, 'rgb(' + edge + ' / 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
}

function paintingRenderer(
  { canvas, picture, crop, width, height, fx, fy }: Extract<BrushRequest, { direction: 'painting' }>,
  ctx: OffscreenCanvasRenderingContext2D,
) {
  const { width: w, height: h } = canvas;
  const sx = w / width, sy = h / height;
  const source = new OffscreenCanvas(w, h);
  const mask = new OffscreenCanvas(w, h);
  const rough = mask.getContext('2d')!;
  source.getContext('2d')!.drawImage(picture, crop.x * sx, crop.y * sy, crop.width * sx, crop.height * sy);
  picture.close();

  const bins: Mark[][] = Array.from({ length: 110 }, () => []);
  PASSES.forEach(([radius, opacity], pass) => {
    const step = radius * 1.72;
    for (let y = -step / 2; y < h + step; y += step) for (let x = -step / 2; x < w + step; x += step) {
      const advance = Math.hypot(x / w - fx, y / h - fy) / .9;
      const t = .82 * advance + pass * .072 + (Math.random() - .5) * .09;
      const bin = Math.max(0, Math.min(bins.length - 1, Math.floor(t * bins.length)));
      bins[bin].push([x + (Math.random() - .5) * step, y + (Math.random() - .5) * step,
        radius * (1.14 + Math.random() * .64), radius * (.51 + Math.random() * .40),
        (Math.random() - .5) * (.60 + opacity / 86)]);
    }
  });
  let drawn = 0;
  return (t: number) => {
    const next = Math.min(bins.length, 1 + Math.floor(t * bins.length));
    for (; drawn < next; drawn++) {
      rough.beginPath();
      for (const [x, y, rx, ry, skew] of bins[drawn]) {
        rough.moveTo(x + rx * Math.cos(skew), y + rx * Math.sin(skew));
        rough.ellipse(x, y, rx, ry, skew, 0, Math.PI * 2);
      }
      rough.fill();
    }
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(source, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(mask, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
  };
}

function paint(request: BrushRequest) {
  const generatedAt = performance.now();
  const { canvas, direction, duration } = request;
  const ctx = canvas.getContext('2d')!;
  const render = request.direction === 'painting' ? paintingRenderer(request, ctx)
    : (t: number) => drawExposure(ctx, request.direction, request.narrow, t);
  const generationMs = performance.now() - generatedAt;
  const frameDrawMs: number[] = [], rafIntervalsMs: number[] = [];
  let last: number | undefined, settled = false;
  function draw(elapsed: number) {
    const drawStart = performance.now();
    if (last !== undefined) rafIntervalsMs.push(drawStart - last);
    last = drawStart;
    const t = Math.min(1, elapsed / (direction === 'painting' ? duration - 200 : duration));
    if (direction !== 'painting' || !settled) {
      render(t);
      frameDrawMs.push(performance.now() - drawStart);
    }
    settled ||= t >= (direction === 'painting' ? 1 : .5);
    if (elapsed >= duration) {
      send({ type: 'end', lastFrameAt: performance.now(), frameDrawMs, rafIntervalsMs });
    } else send({ type: 'frame', elapsed, settled });
  }
  send({ type: 'ready', generationMs, timeOrigin: performance.timeOrigin });
  return draw;
}

let draw: ReturnType<typeof paint> | undefined;
self.addEventListener('message', ({ data }: MessageEvent<BrushRequest | BrushFrame>) => {
  if ('type' in data) draw?.(data.elapsed);
  else draw = paint(data);
});
