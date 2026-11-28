import { useLayoutEffect, useRef } from 'react';
import type { PetClip } from './pet-frames';

export function PetPlayer({ clip, rounds, poster, stillIdle, onEnd }: {
  clip: PetClip;
  rounds: number;
  poster: boolean;
  stillIdle?: boolean;
  onEnd: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const end = useRef(onEnd);
  useLayoutEffect(() => { end.current = onEnd; }, [onEnd]);
  useLayoutEffect(() => {
    const target = canvas.current!;
    const ctx = target.getContext('2d');
    if (!ctx) throw new Error('无法显示宠物画布');
    const { duration, frames } = clip;
    const total = rounds * duration;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let timer: number;
    let clock: number | undefined;
    let elapsed = 0;
    let lastFrame = -1;
    let ended = false;

    function draw(index: number) {
      if (index === lastFrame) return;
      ctx!.clearRect(0, 0, target.width, target.height);
      const { bitmap, offsetY } = frames[index]!;
      ctx!.drawImage(bitmap, 0, offsetY);
      target.dataset.frame = String(index);
      lastFrame = index;
    }

    function step() {
      if (clock === undefined || ended) return;
      if (media.matches && stillIdle) { draw(0); return; }
      const played = elapsed + performance.now() - clock;
      if (played >= total) {
        ended = true;
        end.current();
        return;
      }
      if (media.matches) {
        draw(0);
        if (rounds !== Infinity) timer = window.setTimeout(step, total - played);
        return;
      }
      const inLoop = played % duration;
      let next = 0;
      let index = 0;
      while (index < frames.length - 1 && next + frames[index]!.duration <= inLoop) {
        next += frames[index]!.duration;
        index++;
      }
      draw(index);
      timer = window.setTimeout(step, Math.min(total - played, next + frames[index]!.duration - inLoop));
    }

    function update() {
      window.clearTimeout(timer);
      if (document.hidden) {
        if (clock !== undefined) elapsed += performance.now() - clock;
        clock = undefined;
      } else {
        clock ??= performance.now();
        step();
      }
    }

    draw(0);
    if (!poster) {
      update();
      document.addEventListener('visibilitychange', update);
      media.addEventListener('change', update);
    }
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      media.removeEventListener('change', update);
    };
  }, [clip, rounds, poster, stillIdle]);

  return <canvas className="pet-frame" ref={canvas} width={clip.width} height={clip.height}
    data-duration={poster || rounds === Infinity ? undefined : clip.duration * rounds} aria-hidden="true" />;
}
