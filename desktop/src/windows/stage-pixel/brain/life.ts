import type { PhainonTimeline } from '../../../shared/protocol';
import type { DayPeriod } from '../engine/lighting';

export type StationId = 'desk_seat' | 'window' | 'bed' | 'shelf' | 'lyre' | 'tablet' | 'machine' | 'sun_patch' | 'front';

type Weights = [number, number, number, number, number];
interface Activity {
  action: string;
  station?: StationId;
  duration: [number, number];
  weights: Weights;
}

const HOURS = { dawn: 0, noon: 1, afternoon: 2, dusk: 3, night: 4 } as const satisfies Record<DayPeriod, number>;
// 两条时间线共用生活日程；房间、窗景与调色随时间线变化。
const COTTAGE: readonly Activity[] = [
  { action: 'sit_write', station: 'desk_seat', duration: [40, 120], weights: [2, 3, 3, 2, 2] },
  { action: 'sit_appraise', station: 'desk_seat', duration: [20, 40], weights: [1, 2, 2, 1, 1] },
  { action: 'gaze_window', station: 'window', duration: [15, 40], weights: [3, 1, 2, 3, 1] },
  { action: 'stand_lyre', station: 'lyre', duration: [20, 60], weights: [1, 1, 2, 3, 1] },
  { action: 'read_bed', station: 'bed', duration: [30, 90], weights: [1, 1, 1, 2, 3] },
  { action: 'reach_shelf', station: 'shelf', duration: [4, 4], weights: [1, 1, 1, 1, 1] },
  { action: 'pet_chimera', station: 'sun_patch', duration: [15, 30], weights: [2, 2, 2, 1, 0] },
  { action: 'stretch', duration: [3, 3], weights: [2, 1, 1, 1, 1] },
];
const SCHEDULES: Record<PhainonTimeline, readonly Activity[]> = { pre34: COTTAGE, v36_khaslana: COTTAGE };
const WORK: readonly Activity[] = [
  { action: 'sit_write', station: 'desk_seat', duration: [20, 40], weights: [3, 3, 3, 3, 3] },
  { action: 'watch_dial', station: 'machine', duration: [20, 40], weights: [2, 2, 2, 2, 2] },
  { action: 'oil_gears', station: 'machine', duration: [20, 40], weights: [1, 1, 1, 1, 1] },
];

export interface ScheduledAction { action?: string; station?: StationId }

const range = (min: number, max: number) => min + Math.random() * (max - min);

export class Schedule {
  private current?: Activity;
  private remaining = 0;
  private resting = 0;
  private previous?: Activity;

  constructor(private readonly mode: 'life' | 'work') {}

  advance(seconds: number) {
    if (this.remaining > 0) {
      this.remaining -= seconds;
      if (this.remaining <= 0) this.resting = this.mode === 'life' ? range(3, 8) : 0;
    } else if (this.resting > 0) this.resting -= seconds;
  }

  next(timeline: PhainonTimeline, period: DayPeriod): ScheduledAction {
    if (this.current && this.remaining > 0) return this.current;
    if (this.resting > 0) return { station: this.current?.station };
    const hour = HOURS[period];
    const choices = (this.mode === 'life' ? SCHEDULES[timeline] : WORK)
      .filter(activity => activity !== this.previous && activity.weights[hour] > 0);
    const total = choices.reduce((sum, activity) => sum + activity.weights[hour], 0);
    let point = Math.random() * total;
    for (const activity of choices) {
      point -= activity.weights[hour];
      if (point < 0) {
        this.current = this.previous = activity;
        this.remaining = range(...activity.duration);
        return activity;
      }
    }
    throw new Error('房间日程没有可用动作');
  }
}
