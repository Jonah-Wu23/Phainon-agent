import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { observeWindowVisibility } from '../../../shared/window-visibility';
import type { Framing } from './framing';
import type { SceneCommand, SceneReply, SceneSize, SceneState } from './worker-protocol';
import type { StageEmbodiment, StageLipSync, StagePipeline, StageRig, StageTouch } from './embodiment-types';

export type { StageEmbodiment, StageGesture, StageHitZone, StageLipSync, StagePipeline, StageRig, StageTouch } from './embodiment-types';

export interface StageSceneProps {
  url: string;
  timeline: string;
  themeId?: string;
  characterName?: string;
  active: boolean;
  fpsLimit?: 20;
  pauseToken?: string;
  onPaused?: (token: string) => void;
  transparent?: boolean;
  eco?: boolean;
  framing?: Framing;
  boneAliases?: Record<string, string>;
  rig?: StageRig | null;
  motionManifestUrl?: string | null;
  pipeline?: StagePipeline;
  embodiment?: StageEmbodiment | null;
  lipSync?: StageLipSync | null;
  onTouch?: (touch: StageTouch) => void;
  onReady: (snapshot: ImageBitmap) => void;
  onError: (error: Error) => void;
  onProgress: (fraction: number) => void;
}

const RELEASE_AFTER = 10 * 60 * 1000;
const stageSize = { display: 'block', width: '100%', height: '100%' };
let nextLoadId = 0;
const releasingStages = new Set<Promise<void>>();
// 保留同名诊断条目的最近一批，长期开着舞台时也不会持续积累。
const TIMING_LIMIT = 512;
const timingCounts = new Map<string, number>();

// 主窗先提交 React 卸载，再等待本窗口的 Worker 释放完毕。
export async function awaitStageReleased(): Promise<void> {
  await Promise.all(releasingStages);
}

function sceneError({ message, stack }: { message: string; stack?: string }) {
  const error = new Error(message);
  if (stack) error.stack = stack;
  return error;
}

function workerError(event: ErrorEvent) {
  return event.error instanceof Error ? event.error : new Error(event.message);
}

function releaseWorker(worker: Worker) {
  const release = new Promise<void>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<SceneReply>) => {
      if (data.kind === 'ready') data.snapshot.close();
      else if (data.kind === 'timing') restoreTimings(data);
      else if (data.kind === 'released') {
        if (data.error) reject(sceneError(data.error));
        else {
          performance.clearMarks('easel:stage:released');
          performance.mark('easel:stage:released');
          resolve();
        }
      }
    };
    worker.onerror = event => reject(workerError(event));
    worker.onmessageerror = () => reject(new Error('3D 舞台 Worker 释放确认传输失败'));
    worker.postMessage({ kind: 'dispose' } satisfies SceneCommand);
  }).finally(() => worker.terminate());
  releasingStages.add(release);
  void release.then(
    () => releasingStages.delete(release),
    error => {
      releasingStages.delete(release);
      console.error('3D 舞台 Worker 释放失败', error);
    },
  );
}

function restoreTimings({ timeOrigin, entries }: Extract<SceneReply, { kind: 'timing' }>) {
  const offset = timeOrigin - performance.timeOrigin;
  for (const { name, entryType, startTime, duration, detail } of entries) {
    const key = entryType + ':' + name;
    const count = timingCounts.get(key) ?? 0;
    if (count >= TIMING_LIMIT) {
      if (entryType === 'mark') performance.clearMarks(name);
      else performance.clearMeasures(name);
    }
    timingCounts.set(key, count >= TIMING_LIMIT ? 1 : count + 1);
    const start = startTime + offset;
    if (entryType === 'mark') performance.mark(name, { startTime: start, detail });
    else performance.measure(name, { start, duration, detail });
  }
}

export function StageScene(props: StageSceneProps) {
  const { active, boneAliases, embodiment, fpsLimit, framing, lipSync, motionManifestUrl, pauseToken, pipeline, rig, timeline, transparent = false, url } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const configure = useRef<(() => void) | undefined>(undefined);
  const latest = useRef(props);
  const [released, setReleased] = useState(false);
  const [visible, setVisible] = useState(!document.hidden);
  const windowVisible = useRef(visible);
  latest.current = props;

  useEffect(() => observeWindowVisibility(next => {
    windowVisible.current = next;
    setVisible(next);
    configure.current?.();
  }), []);

  useEffect(() => {
    if (active && visible) {
      setReleased(false);
      return;
    }
    const timer = window.setTimeout(() => setReleased(true), RELEASE_AFTER);
    return () => window.clearTimeout(timer);
  }, [active, visible]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || released) return;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let worker: Worker | undefined;
    let canvas: HTMLCanvasElement | undefined;
    let observer: ResizeObserver | undefined;

    function dispose() {
      if (listeners.signal.aborted) return;
      listeners.abort();
      configure.current = undefined;
      observer?.disconnect();
      canvas?.remove();
      if (worker) releaseWorker(worker);
    }

    function fail(error: Error) {
      if (listeners.signal.aborted) return;
      dispose();
      latest.current.onError(error);
    }

    const connect = () => {
      if (listeners.signal.aborted) return;
      try {
        const element = canvas = document.createElement('canvas');
        element.className = 'stage-3d-canvas';
        element.setAttribute('aria-label', `${latest.current.characterName ?? '角色'}的 3D 陪伴舞台`);
        element.setAttribute('role', 'button');
        element.tabIndex = -1;
        Object.assign(element.style, stageSize, { touchAction: 'none' });
        host.append(element);
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
        const sceneWorker = worker = new Worker(new URL('./stage.worker.ts', import.meta.url), { type: 'module' });
        const send = (message: SceneCommand, transfer: Transferable[] = []) => sceneWorker.postMessage(message, transfer);
        const getState = (): SceneState => ({
          active: latest.current.active && windowVisible.current,
          fpsLimit: latest.current.fpsLimit,
          pauseToken: latest.current.pauseToken,
          timeline: latest.current.timeline,
          themeId: latest.current.themeId,
          framing: latest.current.framing,
          reducedMotion: reducedMotion.matches,
          pipeline: latest.current.pipeline,
          embodiment: latest.current.embodiment,
          lipSync: latest.current.lipSync,
        });
        const getSize = (): SceneSize => {
          const bounds = element.getBoundingClientRect();
          return { width: Math.max(1, Math.round(bounds.width)), height: Math.max(1, Math.round(bounds.height)),
            pixelRatio: Math.min(window.devicePixelRatio, 2) };
        };
        let size = getSize();
        const resize = () => {
          const next = getSize();
          if (next.width === size.width && next.height === size.height && next.pixelRatio === size.pixelRatio) return;
          size = next;
          send({ kind: 'size', size });
        };
        let ready = false;
        let press: PointerEvent | undefined;
        let dragging = false;
        const canTouch = () => ready && latest.current.active && windowVisible.current;
        const stateChanged = () => {
          const state = getState();
          element.tabIndex = ready && state.active ? 0 : -1;
          if (!state.active) cancel();
          send({ kind: 'state', state });
        };
        const coordinates = ({ clientX, clientY }: PointerEvent) => {
          const bounds = element.getBoundingClientRect();
          return { x: (clientX - bounds.left) / Math.max(bounds.width, 1) * 2 - 1,
            y: 1 - (clientY - bounds.top) / Math.max(bounds.height, 1) * 2 };
        };
        const moved = (event: PointerEvent) => press !== undefined &&
          Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) > 10;
        function cancel() {
          if (!press) return;
          press = undefined;
          send({ kind: 'touch-cancel' });
        }
        const move = (event: PointerEvent) => {
          if (press?.pointerId === event.pointerId && !dragging && moved(event)) {
            dragging = true;
            send({ kind: 'touch-drag' });
          }
          const { x, y } = coordinates(event);
          send({ kind: 'move', x: Math.max(-1, Math.min(x, 1)), y: Math.max(-1, Math.min(y, 1)) });
        };
        const startTouch = (event: PointerEvent) => {
          if (!canTouch() || event.button !== 0 || !event.isPrimary || press) return;
          press = event;
          dragging = false;
          element.setPointerCapture(event.pointerId);
          send({ kind: 'touch-start', ...coordinates(event), clientX: event.clientX, clientY: event.clientY,
            inputAt: performance.timeOrigin + event.timeStamp });
        };
        const finishTouch = (event: PointerEvent) => {
          if (press?.pointerId !== event.pointerId) return;
          if (!canTouch()) { cancel(); return; }
          if (!dragging && moved(event)) send({ kind: 'touch-drag' });
          press = undefined;
          send({ kind: 'touch-end', timestamp: new Date(performance.timeOrigin + event.timeStamp).toISOString() });
        };
        const key = (event: KeyboardEvent) => {
          if (event.key !== 'Enter' || event.repeat || !canTouch()) return;
          event.preventDefault();
          const inputAt = performance.timeOrigin + event.timeStamp;
          send({ kind: 'touch-key', inputAt, timestamp: new Date(inputAt).toISOString() });
        };

        sceneWorker.onmessage = ({ data }: MessageEvent<SceneReply>) => {
          if (listeners.signal.aborted) {
            if (data.kind === 'ready') data.snapshot.close();
            return;
          }
          switch (data.kind) {
            case 'ready':
              ready = true;
              if (canTouch()) element.tabIndex = 0;
              latest.current.onReady(data.snapshot);
              break;
            case 'touch': latest.current.onTouch?.(data.touch); break;
            case 'progress': latest.current.onProgress(data.fraction); break;
            case 'timing': restoreTimings(data); break;
            case 'paused': latest.current.onPaused?.(data.token); break;
            case 'error': fail(sceneError(data)); break;
          }
        };
        sceneWorker.onerror = event => {
          sceneWorker.terminate();
          worker = undefined;
          fail(workerError(event));
        };
        sceneWorker.onmessageerror = () => fail(new Error('3D 舞台 Worker 数据传输失败'));
        element.width = Math.floor(size.width * size.pixelRatio);
        element.height = Math.floor(size.height * size.pixelRatio);
        const offscreen = element.transferControlToOffscreen();
        const stageRig = boneAliases ? { ...rig, bone_aliases: { ...boneAliases, ...rig?.bone_aliases } } : rig;
        send({ kind: 'init', canvas: offscreen, url, rig: stageRig, motionManifestUrl, loadId: ++nextLoadId,
          size, transparent, eco: !!props.eco, state: getState() }, [offscreen]);

        configure.current = stateChanged;
        observer = new ResizeObserver(resize);
        observer.observe(element);
        window.addEventListener('resize', resize, options);
        reducedMotion.addEventListener('change', stateChanged, options);
        document.addEventListener('keydown', () => send({ kind: 'interact' }), options);
        element.addEventListener('keydown', key, options);
        element.addEventListener('pointermove', move, options);
        element.addEventListener('pointerenter', () => send({ kind: 'hover', hovered: true }), options);
        element.addEventListener('pointerleave', () => send({ kind: 'hover', hovered: false }), options);
        element.addEventListener('pointerdown', startTouch, options);
        element.addEventListener('pointerup', finishTouch, options);
        element.addEventListener('pointercancel', event => { if (press?.pointerId === event.pointerId) cancel(); }, options);
        element.addEventListener('lostpointercapture', event => { if (press?.pointerId === event.pointerId) cancel(); }, options);
      } catch (cause) {
        fail(cause instanceof Error ? cause : new Error(String(cause)));
      }
    };

    // 等 React 提交卸载及旧 Worker 的确认，再转移一张新画布。
    queueMicrotask(() => { void awaitStageReleased().then(connect, fail); });
    return dispose;
  }, [url, boneAliases, rig, motionManifestUrl, released, transparent, props.eco, props.themeId, props.characterName]);

  useEffect(() => { configure.current?.(); }, [active, fpsLimit, pauseToken, timeline, framing, pipeline, embodiment, lipSync]);
  useEffect(() => {
    if (released && pauseToken) void awaitStageReleased().then(
      () => latest.current.onPaused?.(pauseToken), cause => latest.current.onError(cause),
    );
  }, [released, pauseToken]);

  return <div ref={hostRef} style={stageSize} />;
}
