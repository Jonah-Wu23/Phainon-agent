import type { DayPeriod } from '../engine/lighting';

export type StationId = string;

type Weights = [number, number, number, number, number];
export interface Activity {
  action: string;
  station?: StationId;
  duration: [number, number];
  weights: Weights;
}

const HOURS = { dawn: 0, noon: 1, afternoon: 2, dusk: 3, night: 4 } as const satisfies Record<DayPeriod, number>;
export type Routines = Record<'life' | 'work', readonly Activity[]>;

export interface ScheduledAction { action?: string; station?: StationId }

const range = (min: number, max: number) => min + Math.random() * (max - min);

export class Schedule {
  private current?: Activity;
  private remaining = 0;
  private resting = 0;
  private previous?: Activity;

  constructor(private readonly mode: 'life' | 'work', private readonly activities: readonly Activity[]) {}

  advance(seconds: number) {
    if (this.remaining > 0) {
      this.remaining -= seconds;
      if (this.remaining <= 0) this.resting = this.mode === 'life' ? range(3, 8) : 0;
    } else if (this.resting > 0) this.resting -= seconds;
  }

  next(period: DayPeriod): ScheduledAction {
    if (this.current && this.remaining > 0) return this.current;
    if (this.resting > 0) return { station: this.current?.station };
    const hour = HOURS[period];
    const choices = this.activities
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
