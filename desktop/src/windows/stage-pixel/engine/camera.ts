export interface Viewport {
  width: number;
  height: number;
  scale: number;
  dpr: number;
  narrow: boolean;
}

interface Point { x: number; y: number }
interface Range { min: number; max: number }

const ROOM = { x: 256, y: 320 };
const DEFAULT_CENTER = { x: 138, y: 170 };
const LEFT_EDGE_CSS = 72;
const MAX_SPEED = 40;
const SPRING = 8;

export function viewport(widthCss: number, heightCss: number, dpr: number, narrow: boolean): Viewport {
  const widthDevice = Math.round(widthCss * dpr);
  const heightDevice = Math.round(heightCss * dpr);
  const scale = Math.max(2, narrow
    ? Math.floor(heightDevice / 96)
    : Math.min(Math.floor(heightDevice / 250), Math.floor((widthDevice - LEFT_EDGE_CSS * dpr) / 160)));
  // 最外侧像素由画架裁切，避免整数倍缩放后剩下一条空边。
  return { width: Math.ceil(widthDevice / scale), height: Math.ceil(heightDevice / scale), scale, dpr, narrow };
}

function clamp(value: number, { min, max }: Range): number {
  return Math.min(max, Math.max(min, value));
}

function roomRange(size: number, roomSize: number): Range {
  const travel = roomSize - size;
  return travel >= 0 ? { min: 0, max: travel } : { min: Math.floor(travel / 2), max: Math.floor(travel / 2) };
}

function visibleRange(point: number, start: number, end: number): Range {
  return { min: Math.ceil(point - end), max: Math.floor(point - start) };
}

function fit(bounds: Range, preferred: Range): Range {
  return { min: clamp(preferred.min, bounds), max: clamp(preferred.max, bounds) };
}

function spring(current: number, velocity: number, target: number, dt: number, decay: number) {
  const offset = current - target;
  const rate = velocity + SPRING * offset;
  const next = target + (offset + rate * dt) * decay;
  const position = clamp(next, { min: Math.min(current, target), max: Math.max(current, target) });
  return { position, velocity: position === next ? (velocity - SPRING * rate * dt) * decay : 0 };
}

export class Camera {
  private position = { x: 0, y: 0 };
  private velocity = { x: 0, y: 0 };
  private view?: Viewport;
  private reduced = false;

  update(view: Viewport, feet: Point, focus: Point, dtSeconds: number, reduced: boolean): Point {
    const { width, height, scale, dpr, narrow } = view;
    const left = narrow ? 16 : Math.ceil(LEFT_EDGE_CSS * dpr / scale) + 16;
    const anchorY = narrow ? Math.min(64, Math.floor(height * 2 / 3)) : height / 2;
    const top = Math.min(48, anchorY);
    const bottom = narrow ? height - 16 : height - 40;
    const roomX = roomRange(width, ROOM.x);
    const roomY = roomRange(height, ROOM.y);
    const feetX = visibleRange(feet.x, left, width - 16);
    const feetY = visibleRange(feet.y, top, bottom);
    // 优先留出站位的安全线，房间边界挡住站位时才借用延伸带。
    const standingX = narrow && width >= ROOM.x ? feetX : fit(roomX, feetX);
    const standingY = fit(roomY, feetY);
    const target = narrow ? feet : { x: feet.x * 0.7 + focus.x * 0.3, y: feet.y * 0.7 + focus.y * 0.3 };
    const destination = {
      x: clamp(target.x - width / 2, fit(standingX, visibleRange(target.x, left, width - 16))),
      y: clamp(target.y - anchorY, fit(standingY, visibleRange(target.y, top, bottom))),
    };

    if (!this.view || this.view.width !== width || this.view.height !== height || this.view.narrow !== narrow || (reduced && !this.reduced)) {
      const initialX = reduced ? roomX : standingX;
      const initialY = reduced ? roomY : standingY;
      this.position = narrow && !reduced ? destination : {
        x: clamp(DEFAULT_CENTER.x - width / 2, initialX),
        y: clamp(DEFAULT_CENTER.y - height / 2, initialY),
      };
      this.velocity = { x: 0, y: 0 };
    }
    this.view = view;
    this.reduced = reduced;

    if (reduced) {
      const { x, y } = this.roundPosition();
      if (x !== clamp(x, feetX) || y !== clamp(y, feetY)) {
        this.position = {
          x: clamp(feet.x - width / 2, standingX),
          y: clamp(feet.y - anchorY, standingY),
        };
      }
    } else if (dtSeconds > 0) {
      const decay = Math.exp(-SPRING * dtSeconds);
      const x = spring(this.position.x, this.velocity.x, destination.x, dtSeconds, decay);
      const y = spring(this.position.y, this.velocity.y, destination.y, dtSeconds, decay);
      const dx = x.position - this.position.x;
      const dy = y.position - this.position.y;
      const distance = Math.hypot(dx, dy);
      const speed = Math.hypot(x.velocity, y.velocity);
      const step = distance > MAX_SPEED * dtSeconds ? MAX_SPEED * dtSeconds / distance : 1;
      const rate = speed > MAX_SPEED ? MAX_SPEED / speed : 1;
      this.position = { x: this.position.x + dx * step, y: this.position.y + dy * step };
      this.velocity = { x: x.velocity * rate, y: y.velocity * rate };
    }

    return this.roundPosition();
  }

  private roundPosition(): Point {
    return { x: Math.round(this.position.x), y: Math.round(this.position.y) };
  }
}
