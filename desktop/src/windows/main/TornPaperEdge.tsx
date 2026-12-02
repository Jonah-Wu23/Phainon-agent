import { useLayoutEffect, useRef } from 'react';
import { seeded } from './EaselArtwork';

interface EdgePoint { x: number; y: number; rough: number }
type EdgeContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const layouts = {
  wide: { width: 86, depth: 1, fiberScale: 1, fiberLimit: 63, shadowScale: 1, taper: [68, 82] },
  narrow: { width: 48, depth: .56, fiberScale: .61, fiberLimit: 34, shadowScale: .63, taper: [38, 46] },
} as const;
type EdgeLayout = typeof layouts.wide | typeof layouts.narrow;
const padding = 32;

function tearProfile(length: number, depth: number) {
  const random = seeded(14723);
  const points: EdgePoint[] = [];
  let from: EdgePoint = { x: 15, y: -padding - 2, rough: .5 };
  function add(x: number, y: number, rough: number) {
    points.push({ x: Math.max(4.9, Math.max(6.4, x) * depth), y, rough });
  }
  add(from.x, from.y, from.rough);
  function to(x: number, y: number, rough: number) {
    const span = y - from.y;
    for (let offset = .65 + random() * 1.45; offset < span; offset += .7 + random() * 1.6) {
      const along = offset / span;
      const grain = (random() - .5) * (1 + rough * 2.3) * Math.min(1, along * 4, (1 - along) * 4);
      add(from.x + (x - from.x) * along + grain, from.y + offset, rough);
    }
    from = { x, y, rough };
    add(x, y, rough);
  }

  // 小齿连着撕瓣走。深裂口与长短纸瓣交错，生成顺序不依赖窗口尺寸。
  let center = 18, nextAccent = 33 + random() * 42;
  while (from.y < length + padding) {
    const { x, y } = from;
    const accent = y >= nextAccent;
    const deep = accent && random() < .58;
    if (accent) nextAccent = y + 65 + random() * 79;
    center = center * .71 + (15 + random() * 9) * .29;
    const valley = deep ? 6.6 + random() * 2.3 : center - 1.4 - random() * 5.1;
    const compact = !accent && random() < .23;
    const reach = accent ? 16 + random() * 8 : compact ? 5 + random() * 4 : 8 + random() * 8;
    const crest = Math.min(39, Math.min(x, valley) + reach);
    const rise = Math.max(1.2, (crest - x) / 2.3);
    const fall = Math.max(1.2, (crest - valley) / 2.3);
    const span = Math.max(rise + fall + 1.5, accent ? 17 + random() * 12 : 4.6 + random() * 13.5);
    const bend = rise + (span - rise - fall) * (deep ? .67 + random() * .24 : .14 + random() * .72);
    const rough = .36 + random() * .64;
    const shape = random();
    if (bend > 3 && shape < .47) {
      // 折过的齿肩会留下细小缺角，主瓣仍保持斜切的走势。
      to(x + (crest - x) * .58, y + bend * .48, rough);
      to(x + (crest - x) * .43, y + bend * .67, rough);
    }
    to(crest, y + bend, rough);
    if (span - bend > 4.2 && shape >= .35 && shape < .79) {
      const tail = span - bend;
      to(valley + (crest - valley) * .51, y + bend + tail * .32, rough);
      to(valley + (crest - valley) * .63, y + bend + tail * .56, rough);
    }
    to(valley, y + span, rough);
  }
  return points;
}

function silhouette(ctx: OffscreenCanvasRenderingContext2D, points: EdgePoint[], edgeX: (point: EdgePoint) => number) {
  ctx.beginPath();
  ctx.moveTo(0, points[0]!.y);
  for (const point of points) ctx.lineTo(edgeX(point), point.y);
  ctx.lineTo(0, points[points.length - 1]!.y);
  ctx.closePath();
  ctx.fill();
}

function strand(ctx: EdgeContext, x: number, y: number, tip: number, tilt: number, width: number, curl: number) {
  const reach = tip - x;
  ctx.beginPath();
  ctx.moveTo(x, y - width / 2);
  ctx.quadraticCurveTo(x + reach * .52, y + tilt * .46 + curl - width * .36, tip, y + tilt);
  ctx.quadraticCurveTo(x + reach * .47, y + tilt * .46 + curl + width * .31, x, y + width / 2);
  ctx.closePath();
  ctx.fill();
}

function paperPalette(ctx: OffscreenCanvasRenderingContext2D, paper: string) {
  // 使用 Canvas 实际解析的 CSS 色值，自定义纸色也沿用同一套明暗关系。
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  ctx.clearRect(0, 0, 1, 1);
  const dark = r! * .2126 + g! * .7152 + b! * .0722 < 128;
  const base = dark ? [167, 180, 210] : [255, 248, 227];
  const mix = (amount: number) => {
    const pigment = [r!, g!, b!].map((channel, i) => Math.round(channel + (base[i]! - channel) * amount));
    return (alpha: number) => 'rgba(' + pigment.join(',') + ',' + alpha + ')';
  };
  return { dark, pulp: mix(dark ? .29 : .75), fiber: mix(dark ? .41 : .85) };
}

type PaperPalette = ReturnType<typeof paperPalette>;

function traceEdge(points: EdgePoint[], spacing: () => number, visit: (x: number, y: number, a: EdgePoint, b: EdgePoint) => void) {
  let y = -padding;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    for (; y <= b.y; y += spacing()) {
      const t = (y - a.y) / (b.y - a.y);
      visit(a.x + (b.x - a.x) * t, y, a, b);
    }
  }
}

function drawPaper(ctx: OffscreenCanvasRenderingContext2D, points: EdgePoint[], paper: string, palette: PaperPalette, layout: EdgeLayout) {
  const { dark, pulp } = palette;
  const grain = seeded(13315);
  ctx.fillStyle = pulp(dark ? .40 : .67);
  silhouette(ctx, points, ({ x, rough }) => x + Math.sqrt(layout.depth) * (dark
    ? 1 + grain() * (1.6 + 1.4 * rough) : 2 + grain() * (1.6 + 3.4 * rough)));
  ctx.fillStyle = paper;
  silhouette(ctx, points, ({ x }) => x);

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const slope = (b.x - a.x) / (b.y - a.y);
    const angle = slope / Math.hypot(1, slope);
    if (Math.abs(angle) < .12) continue;
    const inset = .65 + Math.abs(angle) * .62;
    ctx.fillStyle = angle > 0 ? pulp(Math.abs(angle) * (dark ? .25 : .43))
      : 'rgba(25,22,25,' + -angle * (dark ? .31 : .14) + ')';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(Math.max(4.5, b.x - inset), b.y);
    ctx.lineTo(Math.max(4.5, a.x - inset), a.y);
    ctx.fill();
  }

  const split = seeded(86573);
  ctx.globalCompositeOperation = 'destination-out';
  traceEdge(points, () => 3.2 + split() * 5.7, (x, y, a, b) => {
    if (split() > (a.rough + b.rough) * .37) return;
    ctx.fillStyle = 'rgba(0,0,0,.48)';
    strand(ctx, Math.max(4.9, x - 1.6 - split() * 2), y, x + 4, (split() - .5) * 4.6, .3 + split() * .47, 0);
  });
  ctx.globalCompositeOperation = 'source-over';
}

function drawFibers(ctx: CanvasRenderingContext2D, points: EdgePoint[], { dark, fiber }: PaperPalette, layout: EdgeLayout) {
  const strands = seeded(290729), clusters = seeded(95413);
  let tuftStart = -3, tuftEnd = tuftStart + 14 + clusters() * 23;
  function draw(x: number, y: number, reach: number, tilt: number, width: number, alpha: number) {
    const root = Math.max(4.5, x - .75 - strands() * 1.1);
    const tip = Math.min(layout.fiberLimit, x + reach * layout.fiberScale);
    const gradient = ctx.createLinearGradient(root, y, tip, y + tilt);
    gradient.addColorStop(0, fiber(alpha));
    gradient.addColorStop(.52, fiber(alpha * .77));
    gradient.addColorStop(.81, fiber(alpha * .33));
    gradient.addColorStop(1, fiber(0));
    ctx.fillStyle = gradient;
    strand(ctx, root, y, tip, tilt, width, (strands() - .5) * 3.6);
  }
  traceEdge(points, () => 1.1 + strands() * 3.1, (x, y, a, b) => {
    while (y > tuftEnd) {
      tuftStart = tuftEnd + 33 + clusters() * 48;
      tuftEnd = tuftStart + 15 + clusters() * 28;
    }
    draw(x, y, 5 + strands() * 5, (strands() - .5) * 10, .5 + strands() * .39, (dark ? .78 : .89) * (.73 + strands() * .27));
    if (y < tuftStart || strands() < .25) return;
    const slope = (b.x - a.x) / (b.y - a.y);
    const crossing = Math.abs(slope) > .65 && strands() < .50;
    // 朝相邻凹槽斜拉，纤维根埋在纸里，丝尖跨到裂口另一侧。
    const tilt = crossing ? -Math.sign(slope) * (6 + strands() * 12) : (strands() - .5) * 19;
    draw(x, y + .3, 10 + strands() * 10, tilt, .51 + strands() * .58, (dark ? .9 : .97) * (.75 + strands() * .25));
  });
}

function paint(canvas: HTMLCanvasElement, length: number, dpr: number, paper: string, narrow: boolean, layout: EdgeLayout) {
  const width = Math.round(layout.width * dpr);
  const span = Math.ceil(length * dpr);
  const pad = Math.ceil(padding * dpr);
  canvas.width = narrow ? span : width;
  canvas.height = narrow ? width : span;
  const surface = new OffscreenCanvas(width, span + pad * 2);
  const ctx = surface.getContext('2d')!;
  const palette = paperPalette(ctx, paper);
  const points = tearProfile(length, layout.depth);
  ctx.setTransform(dpr, 0, 0, dpr, 0, pad);
  drawPaper(ctx, points, paper, palette, layout);

  const out = canvas.getContext('2d')!;
  // 窄屏将 (纸边深度, 沿边距离) 映射为 (横向距离, 自底缘向上)。
  if (narrow) out.setTransform(0, -1, 1, 0, 0, width);
  const shadows = [[6.5, 2, 11, .16, .42], [3, 1.2, 4.8, .18, .46], [1.4, .7, 1.9, .24, .55]] as const;
  const scale = dpr * layout.shadowScale;
  for (const [x, y, blur, lightAlpha, darkAlpha] of shadows) {
    out.shadowColor = palette.dark ? 'rgba(5,7,15,' + darkAlpha + ')' : 'rgba(38,28,16,' + lightAlpha + ')';
    out.shadowBlur = blur * scale;
    // 将纸身移出画面，只叠影子；窄屏的影子偏移随纸边旋转。
    out.shadowOffsetX = narrow ? y * scale : width + x * scale;
    out.shadowOffsetY = narrow ? -(width + x * scale) : y * scale;
    out.drawImage(surface, -width, -pad);
  }
  out.shadowColor = 'transparent';
  const taper = out.createLinearGradient(layout.taper[0] * dpr, 0, layout.taper[1] * dpr, 0);
  taper.addColorStop(0, 'white');
  taper.addColorStop(1, 'transparent');
  out.globalCompositeOperation = 'destination-in';
  out.fillStyle = taper;
  out.fillRect(0, 0, width, span);
  out.globalCompositeOperation = 'source-over';
  out.drawImage(surface, 0, -pad);
  // 细丝最后单独落笔，不进投影源，也不沾模糊。
  out.scale(dpr, dpr);
  drawFibers(out, points, palette, layout);
}

export function TornPaperEdge({ length, narrow }: { length: number; narrow: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const layout = narrow ? layouts.narrow : layouts.wide;
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const shell = canvas.closest('.easel-shell')!;
    let paper = '', dpr = 0;
    const redraw = () => {
      const nextPaper = getComputedStyle(canvas).getPropertyValue('--paper').trim();
      const nextDpr = Math.min(window.devicePixelRatio, 2);
      if (paper === nextPaper && dpr === nextDpr) return;
      paper = nextPaper;
      dpr = nextDpr;
      paint(canvas, length, dpr, paper, narrow, layout);
    };
    const observer = new MutationObserver(redraw);
    observer.observe(shell, { attributes: true, attributeFilter: ['data-paper', 'data-timeline', 'data-character-custom', 'style'] });
    let resolution: MediaQueryList;
    const watchResolution = () => {
      resolution?.removeEventListener('change', watchResolution);
      resolution = matchMedia('(resolution: ' + window.devicePixelRatio + 'dppx)');
      resolution.addEventListener('change', watchResolution);
      redraw();
    };
    watchResolution();
    return () => {
      observer.disconnect();
      resolution.removeEventListener('change', watchResolution);
    };
  }, [length, narrow, layout]);
  return <canvas ref={ref} className="easel-torn-edge" style={narrow ? { height: layout.width } : { width: layout.width }} aria-hidden="true" />;
}
