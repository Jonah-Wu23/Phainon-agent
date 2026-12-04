import type { Art } from './artworks';
import { artById, coverCrop } from './artworks';
import { paintEdge } from './paint-edge';
import { paintReveal } from './paint-reveal';
import { paintTornEdge } from './torn-edge';
import { reducedMotion } from './utils';

const sunStrength: Record<Art['hour'], number> = {
  清晨: .16,
  正午: .2,
  傍晚: .22,
  黎明: .16,
  黄昏: .18,
};

export function applyArtVars(element: HTMLElement, art: Art) {
  element.dataset.art = art.id;
  element.style.setProperty('--fx', (art.fx * 100).toFixed(2) + '%');
  element.style.setProperty('--fy', (art.fy * 100).toFixed(2) + '%');
  element.style.setProperty('--face-x', ((art.face[0] + art.face[2] / 2) * 100).toFixed(2) + '%');
  element.style.setProperty('--face-y', ((art.face[1] + art.face[3] / 2) * 100).toFixed(2) + '%');
  element.style.setProperty('--face-w', (art.face[2] * 70).toFixed(2) + '%');
  element.style.setProperty('--face-h', (art.face[3] * 70).toFixed(2) + '%');
  element.style.setProperty('--sun-x', (art.sun[0] * 100).toFixed(2) + '%');
  element.style.setProperty('--sun-y', (art.sun[1] * 100).toFixed(2) + '%');
  element.style.setProperty('--sun-angle', art.sunAngle + 'deg');
  element.style.setProperty('--sun-strength', String(sunStrength[art.hour]));
  element.style.setProperty('--sun-delay', String(-(art.id.length % 17)));
}

type EdgeOrientation = 'left' | 'right' | 'top' | 'bottom';
interface Edge { canvas: HTMLCanvasElement; orientation: EdgeOrientation }

export class EaselFrame {
  readonly el: HTMLElement;
  art: Art | undefined;
  private image: HTMLImageElement | undefined;
  private edges: Edge[] = [];
  private fringe: HTMLCanvasElement | undefined;
  private resizeObserver: ResizeObserver;
  private frame = 0;
  private themeListener: () => void;
  private visibilityObserver: IntersectionObserver;
  private inView = false;

  constructor(el: HTMLElement, art?: Art) {
    this.el = el;
    this.art = art;
    this.image = el.querySelector('img') ?? undefined;
    if (art) applyArtVars(el, art);
    this.setupEdges();
    this.setupFringe();
    this.resizeObserver = new ResizeObserver(() => this.schedule());
    this.resizeObserver.observe(el);
    this.themeListener = () => this.schedule();
    window.addEventListener('phainon:theme', this.themeListener);
    this.visibilityObserver = new IntersectionObserver(entries => {
      this.inView = entries[0]?.isIntersecting ?? false;
      if (this.inView) this.schedule();
    }, { rootMargin: '300px' });
    this.visibilityObserver.observe(el);
    this.schedule();
  }

  setArt(art: Art) {
    this.art = art;
    applyArtVars(this.el, art);
    this.schedule();
  }

  setImage(image: HTMLImageElement) {
    this.image = image;
    this.setupFringe();
    this.schedule();
  }

  private setupEdges() {
    const existing = this.el.querySelector<HTMLCanvasElement>('.torn-edge');
    const four = this.el.dataset.edges === 'four';
    if (four) {
      for (const orientation of ['left', 'right', 'top', 'bottom'] as EdgeOrientation[]) {
        const wrap = document.createElement('span');
        wrap.className = 'edge edge--' + orientation;
        wrap.setAttribute('aria-hidden', 'true');
        const canvas = document.createElement('canvas');
        wrap.append(canvas);
        this.el.append(wrap);
        this.edges.push({ canvas, orientation });
      }
      existing?.remove();
      return;
    }
    if (existing) {
      this.edges.push({ canvas: existing, orientation: 'left' });
    }
  }

  private setupFringe() {
    if (!this.art || !this.image || this.el.dataset.fringe === 'off') return;
    if (!this.fringe) {
      this.fringe = document.createElement('canvas');
      this.fringe.className = 'brush-fringe';
      this.fringe.setAttribute('aria-hidden', 'true');
      this.el.append(this.fringe);
    }
  }

  private schedule() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.draw());
  }

  private draw() {
    if (!this.inView) return;
    const rect = this.el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const paper = getComputedStyle(this.el).getPropertyValue('--paper').trim() || '#f4efe3';
    const narrow = window.innerWidth < 960;
    for (const edge of this.edges) {
      if (edge.orientation === 'left' || edge.orientation === 'right') {
        paintTornEdge(edge.canvas, rect.height, false, paper);
      } else {
        const narrowEdge = edge.orientation === 'top' || window.innerWidth >= 960;
        paintTornEdge(edge.canvas, rect.width, narrowEdge, paper);
      }
    }
    if (!this.art || !this.image || !this.image.naturalWidth || narrow) {
      if (this.fringe) this.fringe.style.display = 'none';
      return;
    }
    if (!this.fringe) this.setupFringe();
    if (!this.fringe) return;
    this.fringe.style.display = '';
    const crop = coverCrop(this.art, rect.width, rect.height, this.image.naturalWidth, this.image.naturalHeight);
    const timeline = document.documentElement.dataset.timeline === 'v36_khaslana' ? 'v36_khaslana' : 'pre34';
    paintEdge(this.fringe, { image: this.image, art: this.art, timeline }, crop, rect.width, rect.height, false);
  }

  async reveal(duration = 2600) {
    if (!this.art || !this.image) return;
    if (window.innerWidth < 960) {
      this.image.style.opacity = '1';
      return;
    }
    try {
      await this.image.decode();
    } catch {
      return;
    }
    if (reducedMotion()) return;
    this.image.style.opacity = '0';
    await paintReveal(this.el, this.image, this.art, { duration });
    this.image.style.transition = 'opacity .2s linear';
    this.image.style.opacity = '1';
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.visibilityObserver.disconnect();
    this.resizeObserver.disconnect();
    window.removeEventListener('phainon:theme', this.themeListener);
    this.fringe?.remove();
    for (const edge of this.edges) {
      if (edge.canvas.parentElement?.classList.contains('edge')) edge.canvas.parentElement.remove();
    }
    this.edges = [];
  }
}

export function makeEasel(el: Element, fallback?: string) {
  const image = el.querySelector<HTMLImageElement>('img[data-paint-image]');
  const id = el.getAttribute('data-art') || image?.dataset.paintImage || fallback;
  const art = id ? artById(id) : undefined;
  return new EaselFrame(el as HTMLElement, art);
}
