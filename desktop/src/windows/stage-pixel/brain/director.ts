import type { PixelState, SidecarEvent, TimelineId } from '../../../shared/protocol';
import { periodAt, type DayPeriod } from '../engine/lighting';
import { facingToward, Navigator, type Facing, type NavigationGrid, type Point, type Station } from '../nav';
import { Dialogue, type TabletState } from './dialogue';
import { Schedule, type Routines, type StationId } from './life';

const anchors = ['entry', 'dialogue', 'assistant', 'rest', 'desk', 'away'] as const;
type Anchor = typeof anchors[number];
const beats = [
  'approval.wait', 'delegate.collect', 'delegate.deliver', 'work.supervise',
  'result.celebrate', 'result.error', 'result.recover',
  'dialogue.listen', 'dialogue.think', 'dialogue.reply',
  'dialogue.gaze.user', 'dialogue.gaze.desk', 'dialogue.gaze.assistant', 'dialogue.gaze.away',
  'life.sleep', 'life.wake', 'greet.wave',
] as const;
type Beat = typeof beats[number];
interface Cadence {
  station?: Anchor;
  lookAt?: Anchor;
  action?: string;
  mouth?: string;
  facing?: Facing;
  seconds?: number;
  carrying?: boolean;
  single?: boolean;
}
export type Choreography = Record<Beat, Cadence>;

export function stationAt(room: DirectorRoom, id: StationId): Station {
  const station = room.stations[id];
  if (!station) throw new Error(`工坊缺少站位：${id}`);
  return station;
}

export function verifyChoreography(room: DirectorRoom, sprite: DirectorSprite, choreography: Choreography, routines: Routines) {
  const hasAction = (action: string) => {
    if (!sprite.animations?.[action]?.length) throw new Error(`工坊角色图集缺少动作：${action}`);
  };
  for (const anchor of anchors) stationAt(room, room.anchors[anchor]);
  for (const name of beats) {
    const beat = choreography[name];
    if (!beat) throw new Error(`工坊缺少节拍：${name}`);
    if (beat.station) stationAt(room, room.anchors[beat.station]);
    if (beat.lookAt) stationAt(room, room.anchors[beat.lookAt]);
    if (beat.action) hasAction(beat.action);
    if (beat.mouth) hasAction(beat.mouth);
  }
  for (const activity of [...routines.life, ...routines.work]) {
    if (activity.station) stationAt(room, activity.station);
    hasAction(activity.action);
  }
}

export interface DirectorRoom {
  navigation: NavigationGrid;
  stations: Record<StationId, Station>;
  anchors: Record<Anchor, StationId>;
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
  tablet: TabletState;
  companionSleep: boolean;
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

function directional(prefix: 'walk' | 'idle', facing: Facing, carrying = false) {
  if (carrying) return facing === 'down' ? 'walk_carry_down' : 'walk_carry_side';
  return prefix + '_' + (facing === 'up' || facing === 'down' ? facing : 'side');
}

export class Director {
  private readonly nav: Navigator;
  private readonly dialogue = new Dialogue();
  private readonly life: Schedule;
  private readonly work: Schedule;
  private pixel: PixelState = 'IDLE';
  private delegation?: 'collect' | 'deliver' | 'done';
  private critical?: { state: 'CELEBRATE' | 'ERROR_ALERT'; step: number };
  private expression?: { id: string; step: 'emote' | 'motion' | 'gaze' | 'front' | 'end' };
  private waving = false;
  private readyAt: StationId;
  private point: Point;
  private facing: Facing = 'down';
  private target?: StationId;
  private route: Point[] = [];
  private goal?: Goal;
  private wakeTime = 0;
  private exitTime?: number;
  private action = 'idle_down';
  private actionTime = 0;

  constructor(private readonly room: DirectorRoom, private readonly sprite: DirectorSprite, private readonly choreography: Choreography,
    routines: Routines,
    private readonly custom?: DirectorSprite) {
    this.nav = new Navigator(room.navigation);
    this.readyAt = room.anchors.entry;
    this.point = stationAt(room, this.readyAt);
    this.life = new Schedule('life', routines.life);
    this.work = new Schedule('work', routines.work);
  }

  private beat(name: Beat, layer: Layer, end?: () => void): Goal {
    const { station, action, seconds, carrying, facing, lookAt, single } = this.choreography[name];
    const id = station && this.room.anchors[station];
    const gaze = lookAt && id ? facingToward(stationAt(this.room, id),
      stationAt(this.room, this.room.anchors[lookAt]), 'down') : undefined;
    return { key: name, layer, station: id, action, carrying, facing: facing ?? gaze,
      once: end ? { seconds: seconds!, end, single } : undefined };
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
    if (this.pixel === 'WAITING_APPROVAL') return this.beat('approval.wait', 'work');
    const critical = this.critical;
    if (!critical) return;
    const advance = () => { critical.step++; };
    if (critical.state === 'CELEBRATE' && critical.step === 0) return this.beat('result.celebrate', 'work', advance);
    if (critical.state === 'ERROR_ALERT') {
      if (critical.step === 0) return this.beat('result.error', 'work', advance);
      if (critical.step === 1 || this.pixel === 'ERROR_ALERT') {
        return this.beat('result.recover', 'work', critical.step === 1 ? advance : undefined);
      }
    }
    if (this.pixel === critical.state) return this.beat('work.supervise', 'work');
    this.critical = undefined;
  }

  private conversation(quiet: number): Goal | undefined {
    const dialogue = this.dialogue;
    const base = { layer: 'dialogue', station: this.room.anchors.dialogue } as const;
    if (dialogue.incoming) {
      const incoming = dialogue.incoming;
      const beat = this.beat('dialogue.listen', 'dialogue', () => {
        if (dialogue.incoming === incoming) dialogue.incoming = undefined;
      });
      return { ...beat, key: 'read:' + incoming.id };
    }
    if (dialogue.speaking() || dialogue.preparing()) {
      return this.beat(dialogue.speaking() ? 'dialogue.reply' : 'dialogue.think', 'dialogue');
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
        const gaze = this.beat(`dialogue.gaze.${cue.gaze_target}`, 'dialogue', () => {
          beat.step = cue.gaze_target === 'user' ? 'front' : 'end';
        });
        return { ...gaze, key: 'gaze:' + id };
      }
      if (beat.step === 'front') return { ...base, key: 'front:' + id, station: this.room.anchors.entry,
        once: { seconds: 2, end: () => { beat.step = 'end'; } } };
    }
    if (dialogue.listening()) return this.beat('dialogue.listen', 'dialogue');
    if (this.pixel !== 'DELEGATING' && quiet < 6_000 && this.goal?.layer === 'dialogue') {
      return { ...base, key: 'hold-reply', station: this.goal.station, facing: this.facing };
    }
    if (this.pixel === 'VERDICT_SPEAKING') return { ...this.beat('dialogue.reply', 'dialogue'), key: 'verdict' };
  }

  private ordinaryWork(): Goal | undefined {
    if (!working(this.pixel)) return;
    if (this.delegation === 'collect') {
      return this.beat('delegate.collect', 'work', () => { this.delegation = 'deliver'; });
    }
    if (this.delegation === 'deliver') {
      return this.beat('delegate.deliver', 'work', () => { this.delegation = 'done'; });
    }
    if (this.pixel === 'DELEGATING') return this.beat('work.supervise', 'work');
  }

  private choose(input: DirectorInput, quiet: number, period: DayPeriod): Goal {
    const scripted = this.keyWork() ?? this.conversation(quiet) ?? this.ordinaryWork();
    const layer = scripted?.layer ?? (working(this.pixel) ? 'work' : 'life');
    if (this.waving) return this.beat('greet.wave', layer, () => { this.waving = false; });
    if (scripted) return scripted;
    const hour = input.now.getHours();
    if (layer === 'life' && (hour >= 23 || hour < 6) && quiet >= 180_000) {
      return this.beat('life.sleep', 'life');
    }
    const schedule = layer === 'work' ? this.work : this.life;
    const { action, station } = schedule.next(period);
    return { key: layer + ':' + (action ?? 'rest'), layer, action, station, schedule };
  }

  private place(goal: Goal, reduced: boolean) {
    const id = goal.station;
    const station = id && stationAt(this.room, id);
    if (id === this.readyAt && same(this.point, stationAt(this.room, this.readyAt))) {
      this.route = [];
    } else if (!id || !station || reduced) {
      this.route = [];
      if (id && station) { this.point = station; this.readyAt = id; }
    } else if (this.target !== id || this.route.length === 0) {
      const from = stationAt(this.room, this.readyAt);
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
      const station = stationAt(this.room, goal.station);
      this.point = station;
      this.facing = station.facing;
    }
    if (goal.facing) this.facing = goal.facing;
    this.play(goal.action ?? directional('idle', this.facing), seconds);
    goal.schedule?.advance(seconds);
    if (goal.once && this.actionTime >= goal.once.seconds) goal.once.end();
  }

  private act(goal: Goal, seconds: number, reduced: boolean) {
    const wake = this.choreography['life.wake'];
    if (this.goal?.key !== goal.key && this.action === this.choreography['life.sleep'].action) this.wakeTime = wake.seconds!;
    if (this.wakeTime > 0) {
      const played = Math.min(seconds, this.wakeTime);
      this.play(wake.action!, played);
      this.wakeTime -= played;
      return;
    }
    if (this.goal?.key !== goal.key && this.goal && !reduced && !this.route.length && this.action !== wake.action) {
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
    const quiet = this.dialogue.settledFor(time);
    const goal = this.choose(input, quiet, period);
    this.act(goal, dtSeconds, input.reduced);
    const reply = this.choreography['dialogue.reply'];
    const wake = this.choreography['life.wake'];
    const mouth = this.action === reply.action && this.dialogue.mouthOpen(time, input.lipEnergy) ? reply.mouth : undefined;
    const options = this.action === this.goal?.action ? this.goal.once : undefined;
    const duration = this.action === wake.action ? wake.seconds : options?.single ? options.seconds : undefined;
    const actionTime = duration === undefined ? this.actionTime
      : Math.min(0.999, this.actionTime / duration) * this.clipLength(this.action);
    const snapshot = input.reduced ? { actionFrame: (this.action === wake.action ? this.actionTime >= wake.seconds! / 2
      : options && this.actionTime >= options.seconds / 2) ? 'last' as const : 'first' as const } : {};
    return {
      x: this.point.x, y: this.point.y, period, actionTime,
      action: mouth ?? this.action, flip: this.facing === 'left', ...snapshot,
      focus: goal.layer === 'life' ? this.point : this.room.camera.focus[goal.layer],
      ...(input.typing && goal.layer !== 'dialogue' ? { lookAt: this.room.camera.focus.dialogue } : {}),
      tablet: this.pixel === 'WAITING_APPROVAL' ? 'approval' : this.dialogue.tablet(time, !!input.typing),
      companionSleep: this.action === this.choreography['life.sleep'].action,
    };
  }
}
