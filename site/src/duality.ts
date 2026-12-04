import { artById } from './artworks';
import { EaselFrame } from './easel';
import type { ThemeController } from './theme';
import { clamp, reducedMotion, smoothstep } from './utils';

export class Duality {
  private section: HTMLElement;
  private track: HTMLElement;
  private pre: HTMLElement;
  private v36: HTMLElement;
  private sub: HTMLElement;
  private label: HTMLElement;
  private frame: EaselFrame;
  private preImage: HTMLImageElement;
  private v36Image: HTMLImageElement;
  private theme: ThemeController;
  private manual = 0;
  private frameRequest = 0;
  private state = false;

  constructor(section: HTMLElement, theme: ThemeController) {
    this.section = section;
    this.track = section.querySelector('[data-duality-track]') as HTMLElement;
    this.pre = section.querySelector('[data-duality-pre]') as HTMLElement;
    this.v36 = section.querySelector('[data-duality-v36]') as HTMLElement;
    this.sub = section.querySelector('[data-duality-sub]') as HTMLElement;
    this.label = section.querySelector('[data-duality-label]') as HTMLElement;
    this.theme = theme;
    this.preImage = this.pre.querySelector('img') as HTMLImageElement;
    this.v36Image = this.v36.querySelector('img') as HTMLImageElement;
    const paint = section.querySelector('.duality__paint') as HTMLElement;
    this.frame = new EaselFrame(paint, artById('kv-sword'));
    this.bind();
    this.update();
  }

  private bind() {
    window.addEventListener('scroll', () => this.schedule(), { passive: true });
    window.addEventListener('resize', () => this.schedule(), { passive: true });
    window.addEventListener('phainon:timeline', (event) => {
      const detail = (event as CustomEvent<{ timeline: 'pre34' | 'v36_khaslana' }>).detail;
      this.show(detail.timeline === 'v36_khaslana', false);
    });
    window.addEventListener('phainon:theme-start', (event) => {
      if (!this.inView()) return;
      const detail = (event as CustomEvent<{ to: 'pre34' | 'v36_khaslana' }>).detail;
      this.playManual(detail.to === 'v36_khaslana');
    });
  }

  private inView() {
    const rect = this.section.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight;
  }

  private progress() {
    const rect = this.track.getBoundingClientRect();
    const total = this.track.offsetHeight - window.innerHeight;
    return total > 0 ? clamp(-rect.top / total) : 0;
  }

  private schedule() {
    if (this.frameRequest) return;
    this.frameRequest = requestAnimationFrame(() => {
      this.frameRequest = 0;
      this.update();
    });
  }

  private update() {
    const progress = this.progress();
    const local = smoothstep(clamp((progress - .3) / .4));
    const auto = this.theme.autoPending;
    const isV36 = auto ? local >= .5 : this.theme.current === 'v36_khaslana';
    this.show(isV36, auto);
    if (auto) {
      this.theme.setScrollProgress(progress);
      const band = Math.max(0, Math.sin(Math.PI * local)) * .9;
      this.section.style.setProperty('--duality-sweep', String(local));
      this.section.style.setProperty('--duality-sweep-opacity', String(band));
      this.pre.style.filter = 'brightness(' + (1 - .38 * local) + ') saturate(' + (1 - .18 * local) + ')';
      this.v36.style.filter = 'brightness(' + (.58 + .42 * local) + ') saturate(' + (.72 + .28 * local) + ')';
    } else if (!this.manual) {
      this.section.style.setProperty('--duality-sweep-opacity', '0');
      this.pre.style.filter = '';
      this.v36.style.filter = '';
    }
  }

  private show(v36: boolean, _scrollDriven = false) {
    if (this.state === v36 && this.pre.style.opacity !== '') {
      if (!v36) {
        this.pre.style.opacity = '1';
        this.v36.style.opacity = '0';
      }
      return;
    }
    this.state = v36;
    this.pre.style.opacity = v36 ? '0' : '1';
    this.v36.style.opacity = v36 ? '1' : '0';
    this.sub.textContent = v36 ? '好久不见，搭档。' : '哀丽秘榭，午后。';
    this.label.textContent = v36 ? '熔金的瞳 · 黎明' : '持剑的晴空 · 午后';
    const art = artById(v36 ? 'gold-eyes' : 'kv-sword');
    this.frame.setArt(art);
    this.frame.setImage(v36 ? this.v36Image : this.preImage);
  }

  private playManual(v36: boolean) {
    cancelAnimationFrame(this.manual);
    if (reducedMotion()) {
      this.section.style.setProperty('--duality-sweep', v36 ? '1' : '0');
      this.section.style.setProperty('--duality-sweep-opacity', '0');
      return;
    }
    const start = performance.now();
    const duration = 1800;
    const from = v36 ? 0 : 1;
    const to = v36 ? 1 : 0;
    const run = (now: number) => {
      const t = smoothstep(clamp((now - start) / duration));
      const sweep = from + (to - from) * t;
      this.section.style.setProperty('--duality-sweep', String(sweep));
      this.section.style.setProperty('--duality-sweep-opacity', String(Math.sin(Math.PI * t) * .8));
      if (t < 1) this.manual = requestAnimationFrame(run);
      else {
        this.manual = 0;
        this.section.style.setProperty('--duality-sweep-opacity', '0');
        this.section.style.setProperty('--duality-sweep', String(to));
      }
    };
    this.manual = requestAnimationFrame(run);
  }
}
