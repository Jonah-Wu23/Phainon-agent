import type { Art } from './artworks';
import { artById, artSrcset, galleryIds, hourTint } from './artworks';
import { EaselFrame } from './easel';
import { paintReveal } from './paint-reveal';
import type { ThemeController } from './theme';
import { clamp, reducedMotion } from './utils';

export class Gallery {
  private track: HTMLElement;
  private rail: HTMLElement;
  private title: HTMLElement;
  private hour: HTMLElement;
  private indexLabel: HTMLElement;
  private theme: ThemeController;
  private ids: string[] = [];
  private slides: HTMLElement[] = [];
  private frames: EaselFrame[] = [];
  private active = 0;
  private visible = false;
  private frameRequest = 0;
  private token = 0;
  private narrow = false;
  private observer: IntersectionObserver;
  private resize: () => void;

  constructor(section: HTMLElement, theme: ThemeController) {
    this.track = section.querySelector('[data-gallery-track]') as HTMLElement;
    this.rail = section.querySelector('[data-gallery-rail]') as HTMLElement;
    this.title = section.querySelector('[data-gallery-title]') as HTMLElement;
    this.hour = section.querySelector('[data-gallery-hour]') as HTMLElement;
    this.indexLabel = section.querySelector('[data-gallery-index]') as HTMLElement;
    this.theme = theme;
    this.narrow = window.innerWidth < 960;
    this.build();
    this.observer = new IntersectionObserver((entries) => {
      this.visible = entries[0]?.isIntersecting ?? false;
      if (!this.visible) this.theme.setLocalHour();
      else if (!this.narrow) this.applyAt(this.progress());
    }, { threshold: .05 });
    this.observer.observe(section);
    this.resize = () => {
      const next = window.innerWidth < 960;
      if (next !== this.narrow) {
        this.narrow = next;
        this.paintTransform(0);
      }
      this.schedule();
    };
    window.addEventListener('resize', this.resize, { passive: true });
    window.addEventListener('scroll', () => this.schedule(), { passive: true });
    window.addEventListener('phainon:timeline', () => this.reorder());
    this.schedule();
  }

  private build() {
    for (const frame of this.frames) frame.destroy();
    this.frames = [];
    this.slides = [];
    this.rail.textContent = '';
    this.ids = galleryIds(this.theme.current);
    for (const [index, id] of this.ids.entries()) {
      const art = artById(id);
      const slide = document.createElement('article');
      slide.className = 'gallery-slide';
      slide.dataset.art = id;
      slide.innerHTML =
        '<div class="gallery-paint easel-frame" data-edges="four" data-fringe="off">' +
          '<picture class="paint">' +
            '<source type="image/avif" srcset="' + artSrcset(id, 'avif') + '" sizes="64vw">' +
            '<img src="' + import.meta.env.BASE_URL + 'art/' + id + '-1600.webp" width="1920" height="1080" alt="' + art.title + '" loading="lazy">' +
          '</picture>' +
          '<div class="daylight" aria-hidden="true"></div>' +
          '<div class="grade-shade" aria-hidden="true"></div>' +
          '<div class="grade-light" aria-hidden="true"></div>' +
        '</div>' +
        '<div class="gallery-slide__caption">' +
          '<span class="num">' + String(index + 1).padStart(2, '0') + ' / ' + String(this.ids.length).padStart(2, '0') + '</span>' +
          '<span class="name">' + art.title + '</span>' +
          '<span class="hour">' + art.hour + '</span>' +
        '</div>';
      this.rail.append(slide);
      this.slides.push(slide);
      const paint = slide.querySelector('.gallery-paint') as HTMLElement;
      paint.style.setProperty('--sun-color', hourTint[art.hour].color);
      this.frames.push(new EaselFrame(paint, art));
    }
    this.active = 0;
    this.applyAt(0);
  }

  private reorder() {
    this.token += 1;
    this.build();
    this.applyAt(0);
    this.schedule();
  }

  private progress() {
    const rect = this.track.getBoundingClientRect();
    const total = this.track.offsetHeight - window.innerHeight;
    return total > 0 ? clamp(-rect.top / total) : 0;
  }

  private applyAt(progress: number) {
    if (this.narrow) {
      this.paintTransform(0);
      this.setActive(0, false);
      return;
    }
    const raw = progress * (this.slides.length - 1);
    const step = window.innerWidth * .76;
    this.paintTransform(raw * step);
    this.setActive(Math.round(raw), true);
  }

  private paintTransform(offset: number) {
    this.rail.style.transform = this.narrow ? 'none' : 'translate3d(' + (-offset) + 'px, -50%, 0)';
  }

  private setActive(index: number, reveal: boolean) {
    const next = Math.max(0, Math.min(this.slides.length - 1, index));
    if (next === this.active && this.slides[next]?.classList.contains('is-current')) return;
    this.active = next;
    for (const [i, slide] of this.slides.entries()) slide.classList.toggle('is-current', i === next);
    const art = artById(this.ids[next]);
    this.title.textContent = art.title;
    this.hour.textContent = art.hour;
    this.indexLabel.textContent = String(next + 1).padStart(2, '0') + ' / ' + String(this.slides.length).padStart(2, '0');
    this.theme.setHourTint(art.hour);
    if (reveal && !reducedMotion() && this.visible) this.reveal(art);
  }

  private async reveal(art: Art) {
    const slide = this.slides[this.active];
    const paint = slide?.querySelector('.gallery-paint') as HTMLElement;
    const image = paint?.querySelector('img');
    if (!paint || !image) return;
    const token = ++this.token;
    image.style.opacity = '0';
    await paintReveal(paint, image, art, { duration: 1600 });
    if (token !== this.token) return;
    image.style.transition = 'opacity .2s linear';
    image.style.opacity = '1';
  }

  private schedule() {
    if (!this.visible || this.frameRequest) return;
    this.frameRequest = requestAnimationFrame(() => {
      this.frameRequest = 0;
      this.applyAt(this.progress());
    });
  }
}
