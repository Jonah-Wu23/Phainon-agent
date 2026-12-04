import { showToast } from './toast';
import { hydrateMedia } from './utils';

export class Film {
  private dialog: HTMLDialogElement;
  private video: HTMLVideoElement;
  private bodyOverflow = '';

  constructor(dialog: HTMLDialogElement) {
    this.dialog = dialog;
    this.video = dialog.querySelector('[data-film-video]') as HTMLVideoElement;
    for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-open-film]'))) {
      button.addEventListener('click', () => this.open());
    }
    dialog.querySelector('[data-close-film]')?.addEventListener('click', () => this.close());
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) this.close();
    });
    dialog.addEventListener('close', () => this.afterClose());
    this.video.addEventListener('error', () => showToast('短片加载失败，请稍后再试。'));
  }

  private async open() {
    if (this.dialog.open) return;
    this.bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    hydrateMedia(this.dialog);
    this.dialog.showModal();
    try {
      await this.video.play();
    } catch {
      showToast('浏览器没有开始有声播放，请按画面里的播放键。');
    }
  }

  private close() {
    if (!this.dialog.open) return;
    this.video.pause();
    this.dialog.close();
  }

  private afterClose() {
    this.video.pause();
    this.video.currentTime = 0;
    document.body.style.overflow = this.bodyOverflow;
  }
}
