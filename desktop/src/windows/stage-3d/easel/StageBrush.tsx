import { useEffect, useRef } from 'react';
import type { BrushFrame, BrushReport, BrushRequest } from '../../main/EaselBrush.worker';

interface Props {
  source: ImageBitmap;
  reduced: boolean;
  suspended: boolean;
  onReveal: () => void;
  onEnd: () => void;
  onError: (error: Error) => void;
}

export function StageBrush({ source, reduced, suspended, onReveal, onEnd, onError }: Props) {
  const surface = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onReveal, onEnd, onError });
  const paused = useRef(suspended);
  const clock = useRef<{ sync: () => void } | null>(null);
  callbacks.current = { onReveal, onEnd, onError };
  paused.current = suspended;

  useEffect(() => {
    let cancelled = false;
    let worker: Worker | undefined;
    let animation = 0;
    let elapsed = 0;
    let previous: number | undefined;
    let pending = false;
    let revealed = false;
    let started = false;
    const duration = reduced ? 200 : 1600;
    const reveal = () => {
      if (revealed) return;
      revealed = true;
      callbacks.current.onReveal();
      layer.current!.classList.add('is-settled');
    };
    const fail = (cause: unknown) => {
      if (!cancelled) callbacks.current.onError(cause instanceof Error ? cause : new Error(String(cause)));
    };
    const sample = (now: number) => {
      if (cancelled || paused.current) return;
      if (previous !== undefined) elapsed = Math.min(duration, elapsed + now - previous);
      if (reduced) {
        layer.current!.style.opacity = String(elapsed / duration);
        if (elapsed === duration) { reveal(); callbacks.current.onEnd(); return; }
      } else if (!pending) {
        pending = true;
        worker!.postMessage({ type: 'frame', elapsed } satisfies BrushFrame);
      }
      previous = now;
      animation = requestAnimationFrame(sample);
    };
    const control = { sync: () => {
      cancelAnimationFrame(animation);
      previous = undefined;
      if (started && !cancelled && !paused.current) animation = requestAnimationFrame(sample);
    } };
    clock.current = control;
    const startClock = () => { started = true; control.sync(); };
    async function start() {
      if (cancelled) return;
      if (reduced) {
        const context = surface.current!.getContext('2d')!;
        context.drawImage(source, 0, 0, surface.current!.width, surface.current!.height);
        startClock();
        return;
      }
      const picture = await createImageBitmap(source);
      if (cancelled) { picture.close(); return; }
      worker = new Worker(new URL('../../main/EaselBrush.worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = event => fail(new Error(event.message));
      worker.onmessageerror = () => fail(new Error('舞台覆笔消息无法解码'));
      worker.onmessage = ({ data }: MessageEvent<BrushReport>) => {
        if (cancelled) return;
        if (data.type === 'ready') startClock();
        else if (data.type === 'frame') {
          pending = false;
          if (data.settled) reveal();
        } else {
          cancelAnimationFrame(animation);
          reveal();
          callbacks.current.onEnd();
        }
      };
      const canvas = surface.current!.transferControlToOffscreen();
      worker.postMessage({ direction: 'painting', picture, canvas, duration,
        width: source.width, height: source.height,
        crop: { x: 0, y: 0, width: source.width, height: source.height }, fx: .5, fy: .3,
      } satisfies BrushRequest, [canvas, picture]);
    }
    void Promise.resolve().then(start).catch(fail);
    return () => {
      cancelled = true;
      cancelAnimationFrame(animation);
      worker?.terminate();
      if (clock.current === control) clock.current = null;
    };
  }, [source, reduced]);
  useEffect(() => { clock.current?.sync(); }, [suspended]);

  return <div ref={layer} className={'easel-brush stage-brush' + (reduced ? ' reduced' : '')} aria-hidden="true">
    <canvas ref={surface} width={Math.ceil(source.width / 2)} height={Math.ceil(source.height / 2)} />
  </div>;
}
