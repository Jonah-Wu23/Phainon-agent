import { BLEED, FADE, NARROW_BLEED, NARROW_FADE, handFrameY, seeded } from './EaselArtwork';
import type { Crop, Frame } from './EaselArtwork';

type BrushContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Hsl = [hue: number, saturation: number, lightness: number];
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const hue = (value: number) => (value % 360 + 360) % 360;

function toHsl(r: number, g: number, b: number): Hsl {
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), delta = hi - lo;
  const lightness = (hi + lo) / 510;
  if (!delta) return [0, 0, lightness];
  const sector = hi === r ? (g - b) / delta : hi === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  return [hue(sector * 60), delta / (255 * (1 - Math.abs(2 * lightness - 1))), lightness];
}

function pigment([h, s, l]: Hsl, cool: number, warm: number, warmEdge: boolean, random: () => number) {
  const ember = warmEdge && l < .35 && s >= .18 && (h <= 65 || h >= 345);
  const shift = (target: number) => ((target - h + 540) % 360) - 180;
  const bias = l < .35 ? shift(ember ? warm : cool) * .12 : l > .75 ? shift(warm) * .08 : 0;
  return [hue(h + bias + (random() - .5) * 10), s * 100, clamp(l + (ember ? .045 : 0) + (random() - .5) * .10) * 100] as const;
}

function drawBand(ctx: BrushContext, image: CanvasImageSource, crop: Crop, height: number, narrow: boolean) {
  // 舞台坐标 (x, y) 在窄版画布上是 (height - y, x)，CSS 再将画布转回去。
  if (narrow) ctx.transform(0, 1, -1, 0, height, 0);
  ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height);
}

interface Stroke { tip: number; root: number; along: number; bend: number; width: number; curl: number; color: Hsl; dry: boolean }

// 笔腹和两侧各自弯曲，斜收的圆头让外缘长短错开。
function pull(ctx: BrushContext, { tip, root, along, bend, width, curl }: Stroke, inset = 0) {
  const length = root - tip;
  const x = (t: number) => tip + t * length;
  const y = (t: number) => along + bend * (1 - t) + curl * Math.sin(Math.PI * t);
  const t = inset;
  ctx.beginPath();
  ctx.moveTo(x(t) + width * .38, y(t) - width * .20);
  ctx.bezierCurveTo(x(.33 + t * .48), y(.33 + t * .48) - width * .47, x(.71), y(.71) - width * .67, root, along - width * .30);
  ctx.quadraticCurveTo(root + width * .16, along, root, along + width * .32);
  ctx.bezierCurveTo(x(.78), y(.78) + width * .43, x(.42 + t * .44), y(.42 + t * .44) + width * .58, x(t) + width * .13, y(t) + width * .11);
  ctx.quadraticCurveTo(x(t) - width * .02, y(t) - width * .05, x(t) + width * .38, y(t) - width * .20);
  ctx.fill();
}

const PASSES = [14, 7, 3.5] as const;
// 原画最左一根手指的轮廓；纸缘沿着指腹绕过，保留指尖外的一点底色。
const HAND_CONTOUR = [
  [.411, .23], [.431, .146], [.454, .125], [.475, .105], [.515, .084],
  [.549, .076], [.571, .078], [.584, .088], [.60, .130], [.626, .22],
] as const;

export function paintEdge(canvas: HTMLCanvasElement, frame: Frame, crop: Crop, w: number, h: number, narrow: boolean, composed?: OffscreenCanvas) {
  const span = narrow ? w : h;
  const fade = narrow ? NARROW_FADE : FADE;
  const bleed = narrow ? NARROW_BLEED : BLEED;
  const reaching = !!crop.extend;
  const image = composed ?? frame.image;
  const artBleed = reaching ? bleed : 0;
  const sampleCrop = composed ? { x: -artBleed, y: 0, width: w + artBleed, height: h } : crop;
  const depth = bleed + fade + 1;
  const ratio = Math.min(window.devicePixelRatio, 2);
  canvas.width = Math.ceil(depth * ratio);
  canvas.height = Math.ceil(span * ratio);
  const sx = canvas.width / depth, sy = canvas.height / span;
  const ctx = canvas.getContext('2d')!;
  const stencil = new OffscreenCanvas(canvas.width, canvas.height);
  const mask = stencil.getContext('2d')!;

  const dark = frame.timeline === 'v36_khaslana';
  const warmEdge = dark && narrow;
  const lightDesktop = !dark && !narrow;
  // 窄版暗线在原图下缘采样：第 0 行是露出线，末行贴近画布底边。
  const sampleDepth = warmEdge ? Math.ceil(fade * sx) : 1;
  const sample = new OffscreenCanvas(narrow ? canvas.height : reaching ? canvas.width : 1, narrow ? sampleDepth : canvas.height);
  const sampler = sample.getContext('2d', { willReadFrequently: true })!;
  if (narrow) sampler.setTransform(sy, 0, 0, sx, 0, -(h - fade) * sx + (warmEdge ? 0 : 1));
  else sampler.setTransform(sx, 0, 0, sy, (reaching ? bleed : -fade) * sx, 0);
  sampler.drawImage(image, sampleCrop.x, sampleCrop.y, sampleCrop.width, sampleCrop.height);
  const pixels = sampler.getImageData(0, 0, sample.width, sample.height).data;

  ctx.setTransform(sx, 0, 0, sy, bleed * sx, 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-artBleed, 0, fade + 1 + artBleed, span);
  ctx.clip();
  drawBand(ctx, image, sampleCrop, h, narrow);
  ctx.restore();

  const style = getComputedStyle(canvas);
  const themeHue = (token: string, defaultColor: string) => {
    sampler.resetTransform();
    sampler.clearRect(0, 0, 1, 1);
    sampler.fillStyle = defaultColor;
    sampler.fillStyle = style.getPropertyValue(token).trim() || defaultColor;
    sampler.fillRect(0, 0, 1, 1);
    const [r, g, b] = sampler.getImageData(0, 0, 1, 1).data;
    return toHsl(r!, g!, b!)[0];
  };
  const cool = themeHue('--shade', dark ? '#9c88e0' : '#7b78b5');
  const warm = themeHue('--gold-dawn', dark ? '#e1c28a' : '#d4a12e');
  const random = seeded(7687 + Math.round(span));
  const alongScale = Math.sqrt(fade / FADE);
  const wave = (along: number) => fade * (.06 * Math.sin(along / (26 * alongScale)) + .08 * Math.sin(along / (79 * alongScale) + 1));
  const hand = reaching ? HAND_CONTOUR.map(([y, x]) => [handFrameY(crop, y, h), crop.x + x * crop.width] as const) : [];
  const border = (along: number) => {
    const paper = fade * (warmEdge ? .55 : .71) + wave(along);
    for (let i = 1; i < hand.length; i++) {
      const [y0, x0] = hand[i - 1]!;
      const [y1, x1] = hand[i]!;
      if (along < y0 || along > y1) continue;
      const t = (along - y0) / (y1 - y0);
      return Math.min(paper, x0 + t * (x1 - x0) + wave(along) * .12);
    }
    return paper;
  };

  mask.setTransform(sx, 0, 0, sy, bleed * sx, 0);
  mask.beginPath();
  mask.moveTo(fade + 2, -1);
  for (let along = -1; along < span + 5; along += 2) mask.lineTo(border(along), along);
  mask.lineTo(fade + 2, span + 5);
  mask.fill();

  const strokes: Stroke[] = [];
  for (const [layer, radius] of PASSES.entries()) {
    const step = radius * alongScale * 1.14;
    for (let cell = 0; cell < span; cell += step) {
      const along = Math.min(span - .01, cell + random() * step);
      const p = clamp(random() + wave(along) / fade);
      const smooth = p * p * (3 - 2 * p);
      const long = layer === 0 && random() < .13;
      if (!long && random() >= smooth * smooth) continue;
      let offset = Math.floor(along * sy) * 4;
      if (!warmEdge && !reaching && pixels[offset + 3] !== 255) continue;
      const width = radius * alongScale * (1.35 + random() * .65);
      const edge = border(along);
      const nearFinger = reaching && edge < fade * .42;
      const tip = nearFinger ? Math.max(1 - bleed, edge - fade * (.04 + (1 - p) * .22))
        : long ? -bleed * (.10 + random() * .68) : edge - fade * (.06 + (1 - p) * .64);
      const root = Math.min(fade + .5, edge + fade * (.18 + random() * .12));
      const reach = root - tip;
      const hand = Math.sin(along / (23 * alongScale) + layer * 1.8);
      const bend = reach * (.42 * hand + (random() - .5) * .75);
      const curl = reach * ((hand < 0 ? -.12 : .12) + (random() - .5) * .35);
      if (warmEdge) {
        // 沿笔腹靠根的一段取色，接续笔触下方的原图纹理。
        const sampleAlong = Math.min(canvas.height - 1, Math.max(0, Math.floor((along + .30 * bend + Math.sin(.70 * Math.PI) * curl) * sy)));
        const row = Math.min(sampleDepth - 1, Math.max(0, Math.floor((fade - tip - .70 * reach) * sx)));
        offset = (row * sample.width + sampleAlong) * 4;
        if (pixels[offset + 3] !== 255) continue;
      } else if (reaching) {
        const row = Math.min(canvas.height - 1, Math.floor(along * sy));
        const column = Math.min(sample.width - 1, Math.max(0, Math.floor((root + bleed) * sx)));
        offset = (row * sample.width + column) * 4;
        if (pixels[offset + 3] !== 255) continue;
      }
      const color = toHsl(pixels[offset]!, pixels[offset + 1]!, pixels[offset + 2]!);
      // 留出明度随机偏移的余量，越出左缘的粗笔仍在中间调以上。
      const edgeTip = reaching && !nearFinger ? Math.max(8, tip)
        : lightDesktop && (!long || color[2] < .40) ? Math.max(1, tip) : tip;
      const stroke = { tip: edgeTip, root, along, bend, width, curl, color, dry: layer === 0 };
      strokes.push(stroke);
      const blend = mask.createLinearGradient(edgeTip, 0, root, 0);
      blend.addColorStop(.22, 'transparent');
      blend.addColorStop(.72, '#000');
      mask.fillStyle = blend;
      pull(mask, stroke, .23);
    }
  }

  ctx.resetTransform();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(stencil, 0, 0);
  ctx.setTransform(sx, 0, 0, sy, bleed * sx, 0);
  ctx.globalCompositeOperation = 'destination-over';

  for (const stroke of strokes.reverse()) {
    const { tip, root, along, bend, width, curl, color, dry } = stroke;
    const [h, s, l] = pigment(color, cool, warm, warmEdge || reaching, random);
    const ink = (alpha: number) => 'hsl(' + h + ' ' + s + '% ' + l + '% / ' + alpha + ')';
    const paint = ctx.createLinearGradient(tip, 0, root, 0);
    paint.addColorStop(0, ink(dry ? .20 : .60));
    paint.addColorStop(.26, ink(dry ? .63 : .81));
    paint.addColorStop(.62, ink(.92));
    paint.addColorStop(1, ink(.45));
    ctx.fillStyle = paint;
    pull(ctx, stroke);
    if (!dry) continue;
    ctx.lineCap = 'round';
    const dryFloor = (lightDesktop || reaching) && tip >= 0 ? 1.4 : 1.4 - bleed;
    for (let i = 0; i < 9; i++) {
      const trace = along + bend + ((i + random()) / 9 - .5) * width * 1.16;
      // 起点和线帽都在画布以内，纤维长度各异，空隙保留纸色。
      const reach = tip - (tip - dryFloor) * (.10 + random() * .74);
      const enter = tip + width * (.36 + random() * .55);
      const dryInk = ctx.createLinearGradient(reach, 0, enter, 0);
      dryInk.addColorStop(0, ink(0));
      dryInk.addColorStop(.46, ink(.20 + random() * .29));
      dryInk.addColorStop(1, ink(.75));
      ctx.strokeStyle = dryInk;
      ctx.lineWidth = .30 + random() * alongScale;
      ctx.beginPath();
      const slope = (-bend + Math.PI * curl) / (root - tip);
      ctx.moveTo(reach, trace + (reach - tip) * slope * .48 + (random() - .5) * width * .35);
      ctx.quadraticCurveTo(tip, trace, enter, trace + (enter - tip) * slope);
      ctx.stroke();
    }
  }
}
