import type { StageEmbodiment, StageGesture, StageHitZone, StagePipeline } from './embodiment-types';

type Table = Record<string, unknown>;
export interface EmotionMotion { motion?: string; morphs: ReadonlyMap<string, number> }

function table(value: unknown): Table | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Table : undefined;
}

function get(value: unknown, key: string): unknown {
  const source = table(value);
  return source && Object.hasOwn(source, key) ? source[key] : undefined;
}

export class MotionManifest {
  constructor(private readonly baseUrl: string, private readonly data: Table) {}

  static async load(url: string, signal: AbortSignal): Promise<MotionManifest> {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error('动作清单请求失败：' + response.status + ' ' + url);
    const data = table(await response.json());
    if (data?.schema_version !== 1) throw new Error('动作清单需要 schema_version: 1：' + url);
    return new MotionManifest(response.url || url, data);
  }

  private entry(timeline: string, section: string, key: string): unknown {
    const scoped = get(get(this.data.timelines, timeline), section);
    return get(scoped, key) ?? get(this.data[section], key);
  }

  private asset(path: unknown): string | undefined {
    if (typeof path !== 'string' || !path) return;
    const base = new URL('.', this.baseUrl);
    const url = new URL(path, base);
    if (url.protocol !== base.protocol || url.host !== base.host || !url.pathname.startsWith(base.pathname)
      || !url.pathname.toLowerCase().endsWith('.vmd')) throw new Error('动作清单中的 VMD 路径无效：' + path);
    return url.href;
  }

  named(timeline: string, tag: string): string | undefined {
    const entry = this.entry(timeline, 'motions', tag) ?? this.entry(timeline, 'pipeline', tag);
    return this.asset(entry);
  }

  pipeline(timeline: string, stage: StagePipeline): string | undefined {
    const entry = this.entry(timeline, 'pipeline', stage);
    return this.asset(entry) ?? this.asset(this.entry(timeline, 'pipeline', 'idle'));
  }

  emotion(timeline: string, name: StageEmbodiment['emotion']): EmotionMotion {
    const entry = this.entry(timeline, 'emotion', name);
    const morphs = new Map<string, number>();
    for (const [morph, weight] of Object.entries(table(get(entry, 'morphs')) ?? {})) {
      if (typeof weight === 'number' && Number.isFinite(weight)) morphs.set(morph, weight);
    }
    const motion = typeof entry === 'string' ? entry : get(entry, 'motion');
    return { motion: typeof motion === 'string' ? this.resolve(timeline, motion) : undefined, morphs };
  }

  touch(timeline: string, zone: StageHitZone, gesture: StageGesture): string | undefined {
    const entry = this.entry(timeline, 'touch', zone);
    const motion = get(entry, gesture);
    return typeof motion === 'string' ? this.resolve(timeline, motion) : undefined;
  }

  private resolve(timeline: string, pathOrTag: string): string | undefined {
    return pathOrTag.toLowerCase().endsWith('.vmd') ? this.asset(pathOrTag) : this.named(timeline, pathOrTag);
  }
}
