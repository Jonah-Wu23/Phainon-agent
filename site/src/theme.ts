import type { Art } from './artworks';
import { hourTint } from './artworks';
import { clamp, smoothstep } from './utils';

type Timeline = 'pre34' | 'v36_khaslana';
type Rgb = [number, number, number];

interface Palette {
  paper: Rgb; paperDeep: Rgb; ink: Rgb; ink2: Rgb; ink3: Rgb; line: Rgb;
  accent: Rgb; accentInk: Rgb; accent2: Rgb; accent2Ink: Rgb; shade: Rgb;
  ok: Rgb; bad: Rgb; blaze: Rgb; buttonInk: Rgb;
}

const palettes: Record<Timeline, Palette> = {
  pre34: {
    paper: [244, 239, 227], paperDeep: [234, 226, 208], ink: [34, 48, 60], ink2: [85, 98, 110],
    ink3: [110, 119, 129], line: [216, 205, 182], accent: [63, 127, 181], accentInk: [47, 100, 146],
    accent2: [212, 161, 46], accent2Ink: [122, 90, 18], shade: [123, 120, 181], ok: [70, 111, 57],
    bad: [156, 59, 47], blaze: [240, 178, 63], buttonInk: [255, 255, 255],
  },
  v36_khaslana: {
    paper: [40, 43, 58], paperDeep: [34, 36, 50], ink: [242, 238, 232], ink2: [200, 193, 182],
    ink3: [154, 148, 140], line: [65, 69, 90], accent: [111, 166, 207], accentInk: [111, 166, 207],
    accent2: [225, 194, 138], accent2Ink: [225, 194, 138], shade: [156, 136, 224], ok: [169, 184, 106],
    bad: [238, 122, 98], blaze: [240, 178, 63], buttonInk: [40, 43, 58],
  },
};

const labels: Record<Timeline, string> = {
  pre34: '正午麦田 · 3.4 前',
  v36_khaslana: '重逢的黎明 · 3.4 后',
};

const localHours: Record<string, Art['hour']> = {
  dawn: '清晨', noon: '正午', dusk: '傍晚', night: '黄昏',
};

const paletteKeys: Array<[keyof Palette, string]> = [
  ['paper', '--paper'], ['paperDeep', '--paper-deep'], ['ink', '--ink'], ['ink2', '--ink-2'],
  ['ink3', '--ink-3'], ['line', '--line'], ['accent', '--accent'], ['accentInk', '--accent-ink'],
  ['accent2', '--accent-2'], ['accent2Ink', '--accent-2-ink'], ['shade', '--shade'],
  ['ok', '--ok'], ['bad', '--bad'], ['blaze', '--blaze'], ['buttonInk', '--button-ink'],
];

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
}

function rgb(value: Rgb, alpha = 1) {
  return alpha === 1 ? 'rgb(' + value.join(' ') + ')' : 'rgba(' + value.join(',') + ',' + alpha + ')';
}

function paintPalette(theme: Timeline, other: Timeline, t: number) {
  const a = palettes[theme], b = palettes[other];
  const root = document.documentElement;
  for (const [key, token] of paletteKeys) {
    thisApply(root, token, rgb(mix(a[key], b[key], t)));
  }
  thisApply(root, '--button-bg', rgb(mix(a.accentInk, b.accent2, t)));
  thisApply(root, '--link', rgb(mix(a.accentInk, b.accentInk, t)));
  thisApply(root, '--gold-dawn', rgb(mix(a.accent2, b.accent2, t)));
  const blazeAlpha = t;
  thisApply(root, '--blaze', rgb(mix(a.blaze, b.blaze, t), blazeAlpha));
}

function thisApply(root: HTMLElement, token: string, value: string) {
  root.style.setProperty(token, value);
}

export class ThemeController {
  private timeline: Timeline;
  private autoAllowed: boolean;
  private autoDone: boolean;
  private manualFrame = 0;
  private menu: HTMLElement;
  private menuButton: HTMLButtonElement;
  private label: HTMLElement;
  private options: HTMLButtonElement[];
  private lastProgress = 0;
  private manualFrom: Timeline | null = null;

  constructor() {
    const root = document.documentElement;
    this.timeline = root.dataset.timeline === 'v36_khaslana' ? 'v36_khaslana' : 'pre34';
    const stored = this.readStored();
    this.autoAllowed = stored === null;
    this.autoDone = stored !== null;
    if (stored && stored !== this.timeline) {
      this.timeline = stored;
      root.dataset.timeline = stored;
    }
    this.menu = document.querySelector('[data-timeline-menu]') as HTMLElement;
    this.menuButton = document.querySelector('[data-timeline-button]') as HTMLButtonElement;
    this.label = document.querySelector('[data-timeline-label]') as HTMLElement;
    this.options = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-set-timeline]'));
    this.bind();
    this.syncUi();
    this.setLocalHour();
  }

  private readStored(): Timeline | null {
    try {
      const saved = localStorage.getItem('phainon-site-timeline');
      return saved === 'pre34' || saved === 'v36_khaslana' ? saved : null;
    } catch {
      return null;
    }
  }

  private writeStored(timeline: Timeline) {
    try { localStorage.setItem('phainon-site-timeline', timeline); } catch { /* private mode */ }
  }

  private bind() {
    this.menuButton.addEventListener('click', () => {
      const open = this.menu.hasAttribute('hidden');
      this.menu.toggleAttribute('hidden', !open);
      this.menuButton.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', (event) => {
      if (!(event.target instanceof Node) || this.menu.contains(event.target) || this.menuButton.contains(event.target)) return;
      this.closeMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.closeMenu();
    });
    for (const option of this.options) {
      option.addEventListener('click', () => {
        const next = option.dataset.setTimeline;
        if (next !== 'pre34' && next !== 'v36_khaslana') return;
        this.closeMenu();
        this.setTimeline(next, { animate: true, persist: true });
      });
    }
  }

  private closeMenu() {
    this.menu.setAttribute('hidden', '');
    this.menuButton.setAttribute('aria-expanded', 'false');
  }

  private syncUi() {
    this.label.textContent = labels[this.timeline];
    for (const option of this.options) {
      option.setAttribute('aria-checked', String(option.dataset.setTimeline === this.timeline));
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', this.timeline === 'pre34' ? '#F4EFE3' : '#282B3A');
  }

  private commit(timeline: Timeline, persist: boolean) {
    this.timeline = timeline;
    document.documentElement.dataset.timeline = timeline;
    this.syncUi();
    if (persist) this.writeStored(timeline);
    document.documentElement.style.removeProperty('--blaze');
    for (const [, token] of paletteKeys) document.documentElement.style.removeProperty(token);
    for (const token of ['--button-bg', '--link', '--gold-dawn']) document.documentElement.style.removeProperty(token);
    window.dispatchEvent(new CustomEvent('phainon:timeline', { detail: { timeline } }));
    window.dispatchEvent(new CustomEvent('phainon:theme', { detail: { timeline } }));
  }

  setTimeline(timeline: Timeline, options: { animate?: boolean; persist?: boolean } = {}) {
    cancelAnimationFrame(this.manualFrame);
    this.autoAllowed = false;
    this.autoDone = true;
    if (timeline === this.timeline) {
      this.syncUi();
      if (options.persist) this.writeStored(timeline);
      return;
    }
    if (!options.animate) {
      this.commit(timeline, options.persist ?? false);
      return;
    }
    const from = this.timeline;
    const start = performance.now();
    const duration = 1800;
    this.manualFrom = from;
    window.dispatchEvent(new CustomEvent('phainon:theme-start', { detail: { from, to: timeline } }));
    const run = (now: number) => {
      const t = smoothstep(clamp((now - start) / duration));
      paintPalette(from, timeline, t);
      if (t >= .5 && document.documentElement.dataset.timeline !== timeline) {
        document.documentElement.dataset.timeline = timeline;
        this.label.textContent = labels[timeline];
      }
      if (t < 1) {
        this.manualFrame = requestAnimationFrame(run);
      } else {
        this.manualFrom = null;
        this.commit(timeline, options.persist ?? false);
      }
    };
    this.manualFrame = requestAnimationFrame(run);
  }

  setScrollProgress(progress: number) {
    this.lastProgress = progress;
    if (!this.autoAllowed || this.autoDone) return;
    const t = smoothstep(clamp((progress - .3) / .4));
    if (progress < .3) {
      if (this.timeline !== 'pre34') {
        this.timeline = 'pre34';
        document.documentElement.dataset.timeline = 'pre34';
        this.syncUi();
      }
      document.documentElement.style.removeProperty('--blaze');
      for (const [, token] of paletteKeys) document.documentElement.style.removeProperty(token);
      for (const token of ['--button-bg', '--link', '--gold-dawn']) document.documentElement.style.removeProperty(token);
      return;
    }
    paintPalette('pre34', 'v36_khaslana', t);
    if (t >= .5 && this.timeline !== 'v36_khaslana') {
      this.timeline = 'v36_khaslana';
      document.documentElement.dataset.timeline = 'v36_khaslana';
      this.syncUi();
      window.dispatchEvent(new CustomEvent('phainon:timeline', { detail: { timeline: this.timeline } }));
    }
    if (progress >= .76) {
      this.autoDone = true;
      this.autoAllowed = false;
      this.timeline = 'v36_khaslana';
      this.writeStored('v36_khaslana');
      this.commit('v36_khaslana', true);
    }
  }

  setLocalHour() {
    const hour = localHours[document.documentElement.dataset.hour ?? 'noon'] ?? '正午';
    this.setHourTint(hour);
  }

  setHourTint(hour: Art['hour']) {
    const tint = hourTint[hour];
    if (!tint) return;
    document.documentElement.style.setProperty('--hour-wash', tint.color);
    document.documentElement.style.setProperty('--hour-wash-alpha', String(tint.alpha));
  }

  get current() {
    return this.timeline;
  }

  get progress() {
    return this.lastProgress;
  }

  get animating() {
    return this.manualFrom !== null;
  }

  get autoPending() {
    return this.autoAllowed && !this.autoDone;
  }
}
