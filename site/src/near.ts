import type { Art } from './artworks';
import { artById } from './artworks';
import { EaselFrame } from './easel';
import type { ThemeController } from './theme';
import { reducedMotion } from './utils';

const face = { fx: .5, fy: .42, face: [.35, .07, .3, .42] as [number, number, number, number], sun: [.72, .12] as [number, number] };
const preArt: Art = { ...artById('kv-sword'), id: 'near-pre34', title: '正午麦田', hour: '正午', timeline: 'pre34', ...face };
const v36Art: Art = { ...artById('gold-eyes'), id: 'near-v36', title: '重逢的黎明', hour: '黎明', timeline: 'v36_khaslana', ...face };

export class Near {
  private section: HTMLElement;
  private preVideo: HTMLVideoElement;
  private v36Video: HTMLVideoElement;
  private frame: EaselFrame;
  private theme: ThemeController;
  private audio: HTMLAudioElement;
  private button: HTMLButtonElement;
  private bars: HTMLElement[] = [];
  private context: AudioContext | undefined;
  private analyser: AnalyserNode | undefined;
  private source: MediaElementAudioSourceNode | undefined;
  private raf = 0;
  private visible = false;
  private observer: IntersectionObserver;
  private onTimeline: (event: Event) => void;

  constructor(section: HTMLElement, theme: ThemeController) {
    this.section = section;
    this.theme = theme;
    this.preVideo = section.querySelector('[data-near-pre]') as HTMLVideoElement;
    this.v36Video = section.querySelector('[data-near-v36]') as HTMLVideoElement;
    this.audio = section.querySelector('[data-voice]') as HTMLAudioElement;
    this.button = section.querySelector('[data-listen]') as HTMLButtonElement;
    const paint = section.querySelector('.near__paint') as HTMLElement;
    this.frame = new EaselFrame(paint, theme.current === 'v36_khaslana' ? v36Art : preArt);
    this.buildWaveform();
    this.bindAudio();
    this.applyTimeline();
    this.observer = new IntersectionObserver((entries) => {
      this.visible = entries[0]?.isIntersecting ?? false;
      if (this.visible) this.playActive();
      else this.pauseVideos();
    }, { threshold: .1 });
    this.observer.observe(section);
    this.onTimeline = () => {
      this.applyTimeline();
      if (this.visible) this.playActive();
    };
    window.addEventListener('phainon:timeline', this.onTimeline);
  }

  private buildWaveform() {
    const waveform = this.section.querySelector('[data-waveform]') as HTMLElement;
    waveform.textContent = '';
    for (let i = 0; i < 64; i++) {
      const bar = document.createElement('i');
      bar.style.transform = 'scaleY(.08)';
      waveform.append(bar);
      this.bars.push(bar);
    }
  }

  private bindAudio() {
    this.button.addEventListener('click', async () => {
      if (this.audio.paused) {
        this.ensureAudioGraph();
        this.audio.currentTime = 0;
        try {
          await this.audio.play();
          this.setPlaying(true);
        } catch (cause) {
          console.error('白厄语音播放失败', cause);
          this.setPlaying(false);
        }
      } else {
        this.audio.pause();
        this.setPlaying(false);
      }
    });
    this.audio.addEventListener('ended', () => this.setPlaying(false));
    this.audio.addEventListener('error', () => {
      console.error('白厄语音加载失败', this.audio.error);
      this.setPlaying(false);
    });
  }

  private ensureAudioGraph() {
    if (this.context) {
      if (this.context.state === 'suspended') void this.context.resume();
      return;
    }
    const Context = window.AudioContext;
    this.context = new Context();
    this.source = this.context.createMediaElementSource(this.audio);
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 128;
    this.analyser.smoothingTimeConstant = .72;
    this.source.connect(this.analyser);
    this.analyser.connect(this.context.destination);
  }

  private setPlaying(playing: boolean) {
    this.button.classList.toggle('is-playing', playing);
    this.button.setAttribute('aria-pressed', String(playing));
    this.button.querySelector('[data-listen-label]')!.textContent = playing ? '他在说话' : '听他说一句';
    if (!playing) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      for (const bar of this.bars) bar.style.transform = 'scaleY(.08)';
      return;
    }
    this.drawWave();
  }

  private drawWave() {
    if (!this.analyser) return;
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    const paint = () => {
      this.analyser?.getByteFrequencyData(data);
      for (const [index, bar] of this.bars.entries()) {
        const value = data[index] / 255;
        bar.style.transform = 'scaleY(' + (.08 + value * .92).toFixed(3) + ')';
      }
      if (!reducedMotion()) this.raf = requestAnimationFrame(paint);
    };
    paint();
  }

  private applyTimeline() {
    const v36 = this.theme.current === 'v36_khaslana';
    this.preVideo.classList.toggle('is-active', !v36);
    this.v36Video.classList.toggle('is-active', v36);
    this.frame.setArt(v36 ? v36Art : preArt);
  }

  private playActive() {
    if (reducedMotion()) return;
    const active = this.theme.current === 'v36_khaslana' ? this.v36Video : this.preVideo;
    const inactive = active === this.preVideo ? this.v36Video : this.preVideo;
    inactive.pause();
    if (active.preload !== 'auto') {
      active.preload = 'auto';
      active.load();
    }
    const attempt = active.play();
    if (attempt) void attempt.catch(() => undefined);
  }

  private pauseVideos() {
    this.preVideo.pause();
    this.v36Video.pause();
  }
}
