import type { PhainonTimeline, PixelState, SidecarEvent, TimelineId } from '../../../shared/protocol';
import { periodAt, type DayPeriod } from '../engine/lighting';
import { facingToward, Navigator, type Facing, type NavigationGrid, type Point, type Station } from '../nav';
import { Dialogue, type TabletState } from './dialogue';
import { Schedule, type StationId } from './life';

export interface DirectorRoom {
  navigation: NavigationGrid;
  stations: Record<StationId, Station>;
  camera: { focus: { work: Point; dialogue: Point } };
}

export interface DirectorSprite {
  animations?: Record<string, readonly string[]>;
  motion_tags?: Record<string, string>;
}

export interface DirectorInput {
  now: Date;
  eventTime?: number;
  timeline: TimelineId;
  reduced: boolean;
  typing?: boolean;
  lipEnergy?: number;
  pixelState?: PixelState;
}

export interface DirectorFrame extends Point {
  action: string;
  actionTime: number;
  actionFrame?: 'first' | 'last';
  flip: boolean;
  focus: Point;
  lookAt?: Point;
  period: DayPeriod;
  timeline: PhainonTimeline;
  tablet: TabletState;
  chimeraSleep: boolean;
}

type Layer = 'work' | 'dialogue' | 'life';
type Goal = {
  key: string;
  layer: Layer;
  action?: string;
  station?: StationId;
  facing?: Facing;
  carrying?: boolean;
  once?: { seconds: number; end: () => void; single?: boolean };
  schedule?: Schedule;
};

const FPS = 10;
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const working = (state: PixelState) => state === 'DELEGATING' || state === 'READING'
  || state === 'CODING' || state === 'RUNNING_CMD';
const ease = (layer: Layer, face?: Facing, station?: StationId): Goal =>
  ({ key: layer + ':pause:' + (face ?? station ?? ''), layer, facing: face, station });

function directional(prefix: 'walk' | 'idle', facing: Facing, carrying = false) {
  if (carrying) return facing === 'down' ? 'walk_carry_down' : 'walk_carry_side';
  return prefix + '_' + (facing === 'up' || facing === 'down' ? facing : 'side');
}

export class Director {
  private readonly nav: Navigator;
  private readonly dialogue = new Dialogue();
  private readonly life = new Schedule('life');
  private readonly work = new Schedule('work');
  private pixel: PixelState = 'IDLE';
  private delegation?: 'collect' | 'deliver' | 'done';
  private critical?: { state: 'CELEBRATE' | 'ERROR_ALERT'; step: number };
  private expression?: { id: string; step: 'emote' | 'motion' | 'gaze' | 'front' | 'end' };
  private waving = false;
  private readyAt: StationId = 'front';
  private point: Point;
  private facing: Facing = 'down';
  private target?: StationId;
  private route: Point[] = [];
  private goal?: Goal;
  private wakeTime = 0;
  private exitTime?: number;
  private action = 'idle_down';
  private actionTime = 0;

  constructor(private readonly room: DirectorRoom, private readonly sprite: DirectorSprite,
    private readonly custom?: DirectorSprite) {
    this.nav = new Navigator(room.navigation);
    this.point = room.stations.front;
  }

  ingest(event: SidecarEvent, receivedAt = performance.now()) {
    if (event.event === 'visual.pixel.state_changed') this.setPixel(event.payload.pixel_state);
    this.dialogue.ingest(event, receivedAt);
  }

  clickCharacter() { this.waving = true; }

  private setPixel(state: PixelState) {
    if (state === this.pixel) return;
    this.pixel = state;
    if (state === 'DELEGATING') this.delegation = 'collect';
    else if (!working(state) && state !== 'WAITING_APPROVAL') this.delegation = undefined;
    if (state === 'CELEBRATE' || state === 'ERROR_ALERT') this.critical = { state, step: 0 };
    else if (state === 'DELEGATING' || state === 'WAITING_APPROVAL') this.critical = undefined;
  }

  private clipLength(action: string) {
    return (this.custom?.animations?.[action]?.length || this.sprite.animations?.[action]?.length || 1) / FPS;
  }

  private motionOf(tag: string | null) {
    const tags = (this.custom ?? this.sprite).motion_tags;
    if (!tag || !tags || !Object.hasOwn(tags, tag)) return undefined;
    const action = tags[tag];
    return action && (this.custom?.animations?.[action]?.length || this.sprite.animations?.[action]?.length)
      ? action : undefined;
  }

  private keyWork(): Goal | undefined {
    if (this.pixel === 'WAITING_APPROVAL') return {
      key: 'wait', layer: 'work', action: 'wait_approval', station: 'tablet', facing: 'down',
    };
    const critical = this.critical;
    if (!critical) return;
    const base = { layer: 'work', station: 'machine' } as const;
    const advance = () => { critical.step++; };
    if (critical.state === 'CELEBRATE' && critical.step === 0) return {
      ...base, key: 'cheer', action: 'cheer', facing: 'down', once: { seconds: 0.8, end: advance, single: true },
    };
    if (critical.state === 'ERROR_ALERT') {
      if (critical.step === 0) return {
        ...base, key: 'worried', action: 'worried', once: { seconds: 0.6, end: advance, single: true },
      };
      if (critical.step === 1 || this.pixel === 'ERROR_ALERT') return {
        ...base, key: 'fan', action: 'fan_smoke',
        ...(critical.step === 1 ? { once: { seconds: 1.2, end: advance } } : {}),
      };
    }
    if (this.pixel === critical.state) return ease('work', undefined, 'machine');
    this.critical = undefined;
  }

  private conversation(quiet: number): Goal | undefined {
    const dialogue = this.dialogue;
    const base = { layer: 'dialogue', station: 'tablet' } as const;
    if (dialogue.incoming) {
      const incoming = dialogue.incoming;
      return { ...base, key: 'read:' + incoming.id, action: 'listen_tablet',
        once: { seconds: 0.3, end: () => { if (dialogue.incoming === incoming) dialogue.incoming = undefined; } } };
    }
    if (dialogue.speaking() || dialogue.preparing()) {
      const action = dialogue.speaking() ? 'reply_tablet' : 'think';
      return { ...base, key: action, action };
    }
    const expression = dialogue.expression;
    if (expression) {
      const { id, cue } = expression;
      if (this.expression?.id !== id) this.expression = { id, step: 'emote' };
      const beat = this.expression;
      const motion = this.motionOf(cue.motion_tag);
      if (beat.step === 'emote') return { ...base, key: 'emote:' + id, facing: 'down', action: 'emote_' + cue.emotion,
        once: { seconds: 2.4, end: () => { beat.step = motion ? 'motion' : 'gaze'; } } };
      if (beat.step === 'motion' && motion) return { ...base, key: 'motion:' + id, facing: 'down', action: motion,
        once: { seconds: this.clipLength(motion), end: () => { beat.step = 'gaze'; } } };
      if (beat.step === 'gaze') {
        const stations = this.room.stations;
        const focus = { user: stations.front, desk: stations.desk_seat, assistant: stations.machine, away: stations.window };
        return { ...base, key: 'gaze:' + id,
          facing: cue.gaze_target === 'user' ? 'down' : facingToward(stations.tablet, focus[cue.gaze_target], 'down'),
          once: { seconds: cue.gaze_target === 'user' ? 3 : 1.2,
            end: () => { beat.step = cue.gaze_target === 'user' ? 'front' : 'end'; } } };
      }
      if (beat.step === 'front') return { ...base, key: 'front:' + id, station: 'front',
        once: { seconds: 2, end: () => { beat.step = 'end'; } } };
    }
    if (dialogue.listening()) return { ...base, key: 'listen', action: 'listen_tablet' };
    if (this.pixel !== 'DELEGATING' && quiet < 6_000 && this.goal?.layer === 'dialogue') {
      return { ...base, key: 'hold-reply', station: this.goal.station, facing: this.facing };
    }
    if (this.pixel === 'VERDICT_SPEAKING') return { ...base, key: 'verdict', action: 'reply_tablet' };
  }

  private ordinaryWork(): Goal | undefined {
    if (!working(this.pixel)) return;
    if (this.delegation === 'collect') return {
      key: 'collect', layer: 'work', station: 'tablet', action: 'listen_tablet',
      once: { seconds: 0.4, end: () => { this.delegation = 'deliver'; } },
    };
    if (this.delegation === 'deliver') return {
      key: 'deliver', layer: 'work', station: 'machine', action: 'feed_scroll', carrying: true,
      once: { seconds: 0.8, end: () => { this.delegation = 'done'; }, single: true },
    };
    if (this.pixel === 'DELEGATING') return ease('work', undefined, 'machine');
  }

  private choose(input: DirectorInput, quiet: number, timeline: PhainonTimeline, period: DayPeriod): Goal {
    const scripted = this.keyWork() ?? this.conversation(quiet) ?? this.ordinaryWork();
    const layer = scripted?.layer ?? (working(this.pixel) ? 'work' : 'life');
    if (this.waving) return { layer, key: 'wave', action: 'wave', facing: 'down',
      once: { seconds: 0.6, end: () => { this.waving = false; }, single: true } };
    if (scripted) return scripted;
    const hour = input.now.getHours();
    if (layer === 'life' && (hour >= 23 || hour < 6) && quiet >= 180_000) {
      return { key: 'sleep', layer: 'life', station: 'bed', action: 'sleep' };
    }
    const schedule = layer === 'work' ? this.work : this.life;
    const { action, station } = schedule.next(timeline, period);
    return { key: layer + ':' + (action ?? 'rest'), layer, action, station, schedule };
  }

  private place(goal: Goal, reduced: boolean) {
    const id = goal.station;
    const station = id && this.room.stations[id];
    if (id === this.readyAt && same(this.point, this.room.stations[this.readyAt])) {
      this.route = [];
    } else if (!id || !station || reduced) {
      this.route = [];
      if (id && station) { this.point = station; this.readyAt = id; }
    } else if (this.target !== id || this.route.length === 0) {
      const from = this.room.stations[this.readyAt];
      if (from.approach && same(this.point, from)) this.point = from.approach;
      this.route = this.nav.route(this.point, station.approach ?? station);
    }
    this.target = id;
  }

  private move(seconds: number) {
    const speed = this.room.navigation.speed;
    let timeLeft = seconds;
    for (let next = this.route[0]; next && timeLeft > 0; next = this.route[0]) {
      this.facing = facingToward(this.point, next, this.facing);
      const length = Math.hypot(next.x - this.point.x, next.y - this.point.y);
      if (length <= timeLeft * speed) {
        this.point = next;
        this.route.shift();
        timeLeft -= length / speed;
      } else {
        const step = timeLeft * speed / length;
        this.point = { x: this.point.x + (next.x - this.point.x) * step, y: this.point.y + (next.y - this.point.y) * step };
        timeLeft = 0;
      }
    }
    return timeLeft;
  }

  private play(action: string, seconds: number) {
    if (this.action !== action) { this.action = action; this.actionTime = 0; }
    this.actionTime += seconds;
  }

  private perform(goal: Goal, seconds: number, reduced: boolean) {
    this.place(goal, reduced);
    const walking = this.route.length > 0;
    if (walking) {
      const remaining = this.move(seconds);
      this.play(directional('walk', this.facing, goal.carrying), seconds - remaining);
      if (this.route.length) return;
      seconds = remaining;
    }
    if (goal.station) {
      this.readyAt = goal.station;
      this.point = this.room.stations[goal.station];
      this.facing = this.room.stations[goal.station].facing;
    }
    if (goal.facing) this.facing = goal.facing;
    this.play(goal.action ?? directional('idle', this.facing), seconds);
    goal.schedule?.advance(seconds);
    if (goal.once && this.actionTime >= goal.once.seconds) goal.once.end();
  }

  private act(goal: Goal, seconds: number, reduced: boolean) {
    if (this.goal?.key !== goal.key && this.action === 'sleep') this.wakeTime = 1.2;
    if (this.wakeTime > 0) {
      const played = Math.min(seconds, this.wakeTime);
      this.play('wake', played);
      this.wakeTime -= played;
      return;
    }
    if (this.goal?.key !== goal.key && this.goal && !reduced && !this.route.length && this.action !== 'wake') {
      const cycle = this.clipLength(this.action);
      const phase = this.actionTime % cycle;
      if (phase > 1e-6 && (!this.goal.once || this.actionTime < this.goal.once.seconds)) {
        this.exitTime ??= Math.min(0.6, cycle - phase);
        if (this.exitTime > seconds) {
          this.exitTime -= seconds;
          this.play(this.action, seconds);
          return;
        }
      }
    }
    this.exitTime = undefined;
    if (this.goal?.key !== goal.key) this.actionTime = 0;
    this.goal = goal;
    this.perform(goal, seconds, reduced);
  }

  tick(dtSeconds: number, input: DirectorInput): DirectorFrame {
    if (input.pixelState !== undefined) this.setPixel(input.pixelState);
    const time = input.eventTime ?? performance.now();
    const period = periodAt(input.now);
    const timeline = input.timeline === 'v36_khaslana' ? input.timeline : 'pre34';
    const quiet = this.dialogue.settledFor(time);
    const goal = this.choose(input, quiet, timeline, period);
    this.act(goal, dtSeconds, input.reduced);
    const mouth = this.action === 'reply_tablet' && this.dialogue.mouthOpen(time, input.lipEnergy);
    const options = this.action === this.goal?.action ? this.goal.once : undefined;
    const duration = this.action === 'wake' ? 1.2 : options?.single ? options.seconds : undefined;
    const actionTime = duration === undefined ? this.actionTime
      : Math.min(0.999, this.actionTime / duration) * this.clipLength(this.action);
    const snapshot = input.reduced ? { actionFrame: (this.action === 'wake' ? this.actionTime >= 0.6
      : options && this.actionTime >= options.seconds / 2) ? 'last' as const : 'first' as const } : {};
    return {
      x: this.point.x, y: this.point.y, period, timeline, actionTime,
      action: mouth ? 'reply_tablet_open' : this.action, flip: this.facing === 'left', ...snapshot,
      focus: goal.layer === 'life' ? this.point : this.room.camera.focus[goal.layer],
      ...(input.typing && goal.layer !== 'dialogue' ? { lookAt: this.room.camera.focus.dialogue } : {}),
      tablet: this.pixel === 'WAITING_APPROVAL' ? 'approval' : this.dialogue.tablet(time, !!input.typing),
      chimeraSleep: this.action === 'sleep',
    };
  }
}
