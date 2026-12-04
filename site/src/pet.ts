import { asset, reducedMotion } from './utils';

interface PetFile {
  canvas: [number, number];
  frames: number;
  union_bbox: [number, number, number, number];
  visible_size: [number, number];
  bottom_pad_ratio: number;
}
interface PetManifest {
  states: Record<string, { meaning: string; files: string[]; playback: string }>;
  files: Record<string, PetFile>;
}
type PetState = 'idle' | 'busy' | 'celebrate' | 'heart' | 'dizzy' | 'sleep';

const labels: Record<PetState, string> = {
  idle: '待机', busy: '执行任务', celebrate: '庆祝', heart: '示爱', dizzy: '眩晕', sleep: '睡觉',
};

export class Pet {
  private root: HTMLElement;
  private image: HTMLImageElement;
  private label: HTMLElement;
  private button: HTMLButtonElement;
  private manifest: PetManifest | undefined;
  private base: PetState = 'idle';
  private current: PetState = 'idle';
  private instant: PetState | null = null;
  private instantTimer = 0;
  private idleTimer = 0;
  private idleIndex = -1;
  private cooldownUntil = 0;
  private hiddenAt = 0;
  private lastY = window.scrollY;
  private lastDir = 0;
  private reversals: number[] = [];
  private resizeFrame = 0;

  constructor(root: HTMLElement, story: Element) {
    this.root = root;
    this.image = root.querySelector('[data-pet-image]') as HTMLImageElement;
    this.label = root.querySelector('[data-pet-label]') as HTMLElement;
    this.button = root.querySelector('[data-pet-button]') as HTMLButtonElement;
    const step = story.getAttribute('data-step');
    if (step === '2' || step === '3') this.base = 'busy';
    this.image.addEventListener('load', () => { this.root.hidden = false; }, { once: true });
    this.button.addEventListener('click', () => this.trigger('heart', 3000));
    window.addEventListener('phainon:pet', (event) => {
      const state = (event as CustomEvent<{ state: string }>).detail.state;
      if (state === 'busy') {
        this.base = 'busy';
        this.show();
      } else if (state === 'celebrate') {
        this.base = 'idle';
        this.trigger('celebrate', 3200);
      } else if (state === 'idle') {
        this.base = 'idle';
        this.show();
      }
    });
    window.addEventListener('scroll', () => this.watchShake(), { passive: true });
    document.addEventListener('visibilitychange', () => this.watchVisibility());
    window.addEventListener('resize', () => {
      cancelAnimationFrame(this.resizeFrame);
      this.resizeFrame = requestAnimationFrame(() => this.render());
    });
    this.loadManifest();
  }

  private async loadManifest() {
    try {
      const response = await fetch(asset('pet/manifest.json'));
      if (!response.ok) throw new Error('HTTP ' + response.status);
      this.manifest = await response.json() as PetManifest;
      this.applyIdle();
    } catch (cause) {
      console.error('小奇美拉清单加载失败', cause);
    }
  }

  private watchShake() {
    const y = window.scrollY;
    const delta = y - this.lastY;
    this.lastY = y;
    if (Math.abs(delta) < 8) return;
    const direction = Math.sign(delta);
    if (direction !== this.lastDir && this.lastDir !== 0) {
      const now = performance.now();
      this.reversals.push(now);
      this.reversals = this.reversals.filter(time => now - time < 800);
      if (this.reversals.length >= 4) {
        this.reversals = [];
        if (now > this.cooldownUntil) {
          this.cooldownUntil = now + 4000;
          this.trigger('dizzy', 8500);
        }
      }
    }
    this.lastDir = direction;
  }

  private watchVisibility() {
    if (document.hidden) {
      this.hiddenAt = Date.now();
      return;
    }
    if (!this.hiddenAt) return;
    const away = Date.now() - this.hiddenAt;
    this.hiddenAt = 0;
    if (away > 60000) this.trigger('sleep', 3600);
  }

  private trigger(state: PetState, duration: number) {
    this.instant = state;
    this.current = state;
    this.show();
    window.clearTimeout(this.instantTimer);
    this.instantTimer = window.setTimeout(() => {
      this.instant = null;
      this.show();
    }, duration);
  }

  private show() {
    const next = this.instant ?? this.base;
    this.current = next;
    this.root.dataset.state = next;
    this.label.textContent = labels[next];
    this.button.setAttribute('aria-label', '小奇美拉：' + labels[next]);
    const files = this.manifest?.states[next]?.files ?? [];
    if (!files.length) return;
    let file = files[0];
    if (next === 'idle' && files.length > 1) {
      this.idleIndex = (this.idleIndex + 1) % files.length;
      file = files[this.idleIndex];
    }
    this.setSource(file);
    this.render();
    this.scheduleIdle();
  }

  private setSource(file: string) {
    const still = reducedMotion();
    const base = file.replace(/\.gif$/i, '');
    const path = still ? 'pet/still/' + base + '.webp' : 'pet/web/' + base + '.webp';
    const url = asset(path) + (still ? '' : '?play=' + Math.round(performance.now()));
    this.image.src = url;
  }

  private scheduleIdle() {
    window.clearTimeout(this.idleTimer);
    if (this.current !== 'idle' || !this.manifest) return;
    this.idleTimer = window.setTimeout(() => {
      if (this.instant || this.base !== 'idle') return;
      this.show();
    }, 11000);
  }

  private render() {
    if (!this.manifest) return;
    const files = this.manifest.states[this.current]?.files ?? [];
    const file = files[this.current === 'idle' ? this.idleIndex % files.length : 0];
    const entry = file ? this.manifest.files[file] : undefined;
    if (!entry) return;
    const height = window.innerWidth < 960 ? 56 : 72;
    const scale = height / entry.visible_size[1];
    const width = entry.visible_size[0] * scale;
    const [x, y] = entry.union_bbox;
    this.root.style.setProperty('--pet-w', width.toFixed(2) + 'px');
    this.root.style.setProperty('--pet-h', height + 'px');
    Object.assign(this.image.style, {
      width: (entry.canvas[0] * scale).toFixed(2) + 'px',
      height: (entry.canvas[1] * scale).toFixed(2) + 'px',
      left: (-x * scale).toFixed(2) + 'px',
      top: (-y * scale).toFixed(2) + 'px',
    });
  }

  private applyIdle() {
    this.current = this.base;
    this.show();
  }
}
