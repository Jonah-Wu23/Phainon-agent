import type { Art } from './artworks';
import { artById } from './artworks';
import { applyArtVars } from './easel';
import { loadImage, paintReveal } from './paint-reveal';
import { paintPixelTear } from './pixel-tear';
import { asset, clamp, reducedMotion } from './utils';

type StageName = 'pre34' | 'pixel' | 'wheat';
const thresholds = [.02, .22, .42, .62, .82];
const messageText = '把麦田的风声留在这段音乐里，陪我一起做完吧。';

const baseArt = artById('wheat-book');
const pre34Art: Art = {
  ...baseArt, id: 'pre34-scene', title: '正午麦田', hour: '正午', timeline: 'pre34',
  fx: .5, fy: .44, face: [.35, .08, .3, .44], sun: [.78, .1],
};
const pixelArt: Art = {
  ...baseArt, id: 'pixel-scene', title: '麦田小屋', hour: '正午', timeline: 'pre34',
  fx: .5, fy: .48, face: [.39, .11, .22, .34], sun: [.7, .18],
};

function splitChars(element: HTMLElement) {
  if (element.dataset.split === 'true') return;
  const text = element.textContent ?? '';
  element.setAttribute('aria-label', text);
  element.textContent = '';
  Array.from(text).forEach((char, index) => {
    const span = document.createElement('span');
    span.className = 'char';
    span.style.setProperty('--i', String(index));
    span.textContent = char === ' ' ? '\u00a0' : char;
    element.append(span);
  });
  element.dataset.split = 'true';
}

export class Story {
  private section: HTMLElement;
  private track: HTMLElement;
  private easelEl: HTMLElement;
  private sticky: HTMLElement;
  private titles: HTMLElement[];
  private count: HTMLElement;
  private reveals: HTMLElement[];
  private composer: HTMLElement;
  private draft: HTMLElement;
  private caret: HTMLElement;
  private userMessage: HTMLElement;
  private announcement: HTMLElement;
  private preVideo: HTMLVideoElement;
  private pixelA: HTMLVideoElement;
  private pixelB: HTMLVideoElement;
  private pixelStage: HTMLElement;
  private stages: Record<StageName, HTMLElement>;
  private step = 0;
  private stage: StageName = 'pre34';
  private stageToken = 0;
  private typingTimer = 0;
  private pixelTimer = 0;
  private typingStarted = false;
  private sent = false;
  private visible = false;
  private cached: Record<string, HTMLImageElement> = {};
  private frameRequest = 0;
  private observer: IntersectionObserver;
  private edgeObserver: ResizeObserver;
  private edgeKey = '';
  private petTimer = 0;

  constructor(section: HTMLElement) {
    this.section = section;
    this.track = section.querySelector('[data-story-track]') as HTMLElement;
    this.easelEl = section.querySelector('[data-story-easel]') as HTMLElement;
    this.sticky = section.querySelector('.story__sticky') as HTMLElement;
    this.titles = Array.from(section.querySelectorAll<HTMLElement>('[data-step-title]'));
    this.count = section.querySelector('[data-step-count]') as HTMLElement;
    this.reveals = Array.from(section.querySelectorAll<HTMLElement>('[data-reveal]'));
    this.composer = section.querySelector('.composer') as HTMLElement;
    this.draft = section.querySelector('[data-draft]') as HTMLElement;
    this.caret = section.querySelector('[data-caret]') as HTMLElement;
    this.userMessage = section.querySelector('.msg--user') as HTMLElement;
    this.announcement = section.querySelector('[data-story-announcement]') as HTMLElement;
    this.preVideo = section.querySelector('[data-video-pre]') as HTMLVideoElement;
    this.pixelA = section.querySelector('[data-pixel="a"]') as HTMLVideoElement;
    this.pixelB = section.querySelector('[data-pixel="b"]') as HTMLVideoElement;
    this.pixelStage = section.querySelector('[data-stage="pixel"]') as HTMLElement;
    this.stages = {
      pre34: section.querySelector('[data-stage="pre34"]') as HTMLElement,
      pixel: this.pixelStage,
      wheat: section.querySelector('[data-stage="wheat"]') as HTMLElement,
    };
    for (const bubble of Array.from(section.querySelectorAll<HTMLElement>('[data-typewrite]'))) splitChars(bubble);
    applyArtVars(this.easelEl, pre34Art);
    this.activate('pre34', false);
    this.observer = new IntersectionObserver((entries) => {
      this.visible = entries[0]?.isIntersecting ?? false;
      if (this.visible) {
        this.loadVideos();
        if (this.step <= 1) {
          this.startTyping();
          if (this.stage === 'pre34') this.play(this.preVideo);
        } else if (this.stage === 'pixel') {
          this.play(this.pixelStage.classList.contains('is-second') ? this.pixelB : this.pixelA);
        }
      } else {
        this.pauseVideos();
      }
    }, { threshold: .15 });
    this.observer.observe(section);
    this.edgeObserver = new ResizeObserver(() => this.updatePixelTear());
    this.edgeObserver.observe(this.easelEl);
    this.updatePixelTear();
    this.bind();
    this.update(0);
  }

  private updatePixelTear() {
    const rect = this.easelEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const narrow = window.innerWidth < 960;
    const key = [Math.round(rect.width), Math.round(rect.height), window.devicePixelRatio, narrow].join(':');
    if (key === this.edgeKey) return;
    this.edgeKey = key;
    paintPixelTear([this.pixelA, this.pixelB], rect.width, rect.height, narrow);
  }

  private bind() {
    const tick = () => {
      this.frameRequest = 0;
      const rect = this.track.getBoundingClientRect();
      const total = this.track.offsetHeight - window.innerHeight;
      if (!total) return;
      const pinned = rect.top <= 1 && rect.bottom >= this.sticky.offsetHeight - 1;
      this.section.classList.toggle('is-pinned', pinned);
      const progress = clamp(-rect.top / total);
      this.update(progress);
    };
    const request = () => {
      if (this.frameRequest) return;
      this.frameRequest = requestAnimationFrame(tick);
    };
    window.addEventListener('scroll', request, { passive: true });
    window.addEventListener('resize', request, { passive: true });
    request();
  }

  private loadVideos() {
    for (const video of [this.preVideo, this.pixelA, this.pixelB]) {
      if (video.preload !== 'auto') {
        video.preload = 'auto';
        video.load();
      }
    }
  }

  private pauseVideos() {
    for (const video of [this.preVideo, this.pixelA, this.pixelB]) video.pause();
  }

  private play(video: HTMLVideoElement) {
    if (reducedMotion() || !video.paused) return;
    const attempt = video.play();
    if (attempt) void attempt.catch(() => undefined);
  }

  private update(progress: number) {
    const step = progress < thresholds[0] ? 1 : Math.min(5, thresholds.filter(value => progress >= value).length);
    if (step !== this.step) this.setStep(step);
    if (step === 1 && !this.sent) {
      if (reducedMotion()) this.finishTyping();
      else if (this.visible) this.startTyping();
    }
  }

  private setStep(step: number) {
    const previous = this.step;
    this.step = step;
    this.section.dataset.step = String(step);
    this.count.textContent = String(step).padStart(2, '0');
    for (const [index, title] of this.titles.entries()) {
      const active = index === step - 1;
      title.classList.toggle('is-current', active);
      title.classList.toggle('is-leaving', index < step - 1);
      title.setAttribute('aria-hidden', String(!active));
    }
    for (const reveal of this.reveals) {
      const at = Number(reveal.dataset.reveal ?? '0');
      reveal.classList.toggle('is-shown', at <= step);
    }
    if (step >= 2) this.finishTyping();
    if (step >= 2) this.animatePhainon();
    if (step >= 3) this.composer.classList.remove('is-typing');
    if (step !== previous) {
      this.announce(step);
      this.routeStage(step);
      this.routePet(step);
    }
    this.scrollChat();
  }

  private announce(step: number) {
    const words = ['你开口', '他接过去', '一边聊，一边做', '他回信', '在聊天里做完'];
    this.announcement.textContent = '第 ' + step + ' 步，' + words[step - 1] + '。';
  }

  private routeStage(step: number) {
    if (step <= 1) this.transition('pre34', pre34Art, 'media/pre34-poster.webp', 2400);
    else if (step <= 3) {
      this.transition('pixel', pixelArt, 'media/pixel-scroll-poster.webp', 2400);
      if (this.stage === 'pixel') this.runPixelSequence();
    } else {
      this.transition('wheat', artById('wheat-book'), undefined, 2400);
    }
  }

  private routePet(step: number) {
    window.clearTimeout(this.petTimer);
    if (step === 2 || step === 3) this.pet('busy');
    else if (step === 4) {
      this.pet('celebrate');
      this.petTimer = window.setTimeout(() => {
        if (this.step >= 4) this.pet('idle');
      }, 3200);
    } else this.pet('idle');
  }

  private scrollChat() {
    const chat = this.section.querySelector<HTMLElement>('.chat');
    if (!chat) return;
    requestAnimationFrame(() => {
      if (chat.scrollHeight > chat.clientHeight) chat.scrollTo({ top: chat.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
    });
  }

  private pet(state: string) {
    window.dispatchEvent(new CustomEvent('phainon:pet', { detail: { state } }));
  }

  private async transition(stage: StageName, art: Art, poster: string | undefined, duration: number) {
    if (this.stage === stage) {
      if (stage === 'pre34' && this.step <= 1 && this.visible) this.play(this.preVideo);
      return;
    }
    const token = ++this.stageToken;
    const targetImage = stage === 'wheat'
      ? this.easelEl.querySelector<HTMLImageElement>('img[data-paint-image="wheat-book"]')
      : await this.getPoster(poster);
    if (token !== this.stageToken) return;
    if (!targetImage) {
      this.activate(stage, true);
      return;
    }
    applyArtVars(this.easelEl, art);
    await targetImage.decode().catch(() => undefined);
    if (token !== this.stageToken) return;
    await paintReveal(this.easelEl, targetImage, art, { duration });
    if (token !== this.stageToken) return;
    this.activate(stage, true);
  }

  private async getPoster(src: string | undefined) {
    if (!src) return null;
    if (this.cached[src]) return this.cached[src];
    const image = await loadImage(asset(src));
    this.cached[src] = image;
    return image;
  }

  private activate(stage: StageName, play: boolean) {
    this.stage = stage;
    for (const [name, element] of Object.entries(this.stages)) {
      element.classList.toggle('is-active', name === stage);
    }
    if (stage === 'pre34') {
      this.pixelStage.classList.remove('is-second');
      if (play && this.visible) this.play(this.preVideo);
    } else if (stage === 'pixel') {
      if (play) {
        if (this.visible) this.play(this.pixelA);
        this.runPixelSequence();
      }
    } else {
      this.pauseVideos();
    }
  }

  private runPixelSequence() {
    if (!this.visible || this.stage !== 'pixel') return;
    window.clearTimeout(this.pixelTimer);
    this.pixelStage.classList.remove('is-second');
    this.pixelB.pause();
    this.pixelB.currentTime = 0;
    if (this.visible) this.play(this.pixelA);
    this.pixelTimer = window.setTimeout(() => {
      if (this.stage !== 'pixel' || !this.visible) return;
      this.pixelStage.classList.add('is-second');
      this.play(this.pixelB);
      window.setTimeout(() => this.pixelA.pause(), 500);
    }, 3600);
  }

  private startTyping() {
    if (this.typingStarted || this.sent) return;
    this.typingStarted = true;
    window.clearTimeout(this.typingTimer);
    if (reducedMotion()) {
      this.finishTyping();
      return;
    }
    const chars = Array.from(messageText);
    let index = 0;
    this.composer.classList.add('is-typing');
    this.caret.style.left = '13px';
    const type = () => {
      if (this.sent) return;
      index += 1;
      this.draft.textContent = chars.slice(0, index).join('');
      this.caret.style.left = 'calc(13px + ' + this.measureDraft(index) + 'px)';
      if (index < chars.length) {
        this.typingTimer = window.setTimeout(type, 45);
      } else {
        this.typingTimer = window.setTimeout(() => this.finishTyping(), 520);
      }
    };
    this.typingTimer = window.setTimeout(type, 340);
  }

  private measureCanvas: HTMLCanvasElement | null = null;

  private measureDraft(index: number): number {
    const chars = Array.from(messageText);
    const canvas = this.measureCanvas ?? (this.measureCanvas = document.createElement('canvas'));
    const context = canvas.getContext('2d');
    if (!context) return index * 15;
    context.font = getComputedStyle(this.draft).font;
    return context.measureText(chars.slice(0, index).join('')).width;
  }

  private finishTyping() {
    if (this.sent) return;
    this.sent = true;
    window.clearTimeout(this.typingTimer);
    this.draft.textContent = '';
    this.composer.classList.remove('is-typing');
    this.userMessage.classList.add('is-sent', 'is-shown');
    this.scrollChat();
  }

  private animatePhainon() {
    for (const bubble of Array.from(this.section.querySelectorAll<HTMLElement>('[data-typewrite]'))) {
      bubble.classList.add('is-typing');
    }
  }
}
