import type { StageGesture, StageHitZone, StageTouch } from './embodiment-types';
import type { TouchStart } from './worker-protocol';

const DOUBLE_MS = 280;
const LONG_MS = 500;
type Press = TouchStart & { zone: StageHitZone; held: boolean; dragged?: boolean };

export class StageTouches {
  private press?: Press;
  private heldTimer?: ReturnType<typeof setTimeout>;
  private tap?: { press: Press; timestamp: string };
  private tapTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly feedback: (zone: StageHitZone, inputAt: number) => void,
    private readonly play: (zone: StageHitZone, gesture: StageGesture) => void,
    private readonly emit: (touch: StageTouch) => void,
  ) {}

  start(point: TouchStart, zone: StageHitZone) {
    this.cancelPress();
    const press = this.press = { ...point, zone, held: false };
    this.feedback(zone, point.inputAt);
    this.heldTimer = setTimeout(() => this.hold(press), Math.max(0, LONG_MS - this.inputAge(point.inputAt)));
  }

  drag() {
    if (!this.press || this.press.dragged) return;
    clearTimeout(this.heldTimer);
    this.press.dragged = true;
    this.flushTap();
    this.play(this.press.zone, 'drag');
  }

  end(timestamp: string) {
    const press = this.press;
    if (!press) return;
    if (press.dragged) {
      this.cancelPress();
      this.emit({ hit_zone: press.zone, gesture: 'drag', timestamp });
      return;
    }
    if (!press.held && Date.parse(timestamp) - press.inputAt >= LONG_MS) this.hold(press);
    this.cancelPress();
    if (press.held) {
      this.emit({ hit_zone: press.zone, gesture: 'long_press', timestamp });
      return;
    }
    if (this.tap?.press.zone === press.zone && Math.hypot(this.tap.press.clientX - press.clientX,
      this.tap.press.clientY - press.clientY) <= 24) {
      this.clearTap();
      this.play(press.zone, 'double_tap');
      this.emit({ hit_zone: press.zone, gesture: 'double_tap', timestamp });
      return;
    }
    this.flushTap();
    this.play(press.zone, 'tap');
    this.tap = { press, timestamp };
    this.tapTimer = setTimeout(() => this.flushTap(), DOUBLE_MS);
  }

  key(inputAt: number, timestamp: string) {
    this.flushTap();
    this.feedback('head', inputAt);
    this.play('head', 'tap');
    this.emit({ hit_zone: 'head', gesture: 'tap', timestamp });
  }

  cancelPress() {
    clearTimeout(this.heldTimer);
    this.press = undefined;
  }

  reset() {
    this.cancelPress();
    this.clearTap();
  }

  private inputAge(inputAt: number): number {
    return performance.timeOrigin + performance.now() - inputAt;
  }

  private hold(press: Press) {
    press.held = true;
    this.play(press.zone, 'long_press');
  }

  private clearTap() {
    clearTimeout(this.tapTimer);
    this.tap = undefined;
  }

  private flushTap() {
    if (this.tap) this.emit({ hit_zone: this.tap.press.zone, gesture: 'tap', timestamp: this.tap.timestamp });
    this.clearTap();
  }
}
