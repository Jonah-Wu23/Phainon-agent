import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStagePartner } from '../stage-3d/easel/useStagePartner';
import { ArrowRight, Pin, RotateCw } from 'lucide-react';
import { errorText } from '../../shared/protocol';
import type { PhainonTimeline, StageAssets, TimelineId } from '../../shared/protocol';
import { BLEED, artworkLayout, composeArtwork, decodeArtwork, frameCrop, listPaintings } from './EaselArtwork';
import type { Artwork, ArtworkLayout, Frame } from './EaselArtwork';
import { paintEdge } from './EaselEdge';
import type { BrushFrame, BrushReport, BrushRequest, Direction } from './EaselBrush.worker';
import { LETTER_SWEEP_CLOCK } from './EaselPaper';
import { useWorkshopStage, Workshop } from './Workshop';
import type { WorkshopStatus } from './Workshop';
import { EaselStage } from '../stage-3d/easel/EaselStage';
import type { StageStatus } from '../stage-3d/easel/EaselStage';

interface Props {
  onAssetsChanged: () => void;
  timeline: TimelineId; paused: boolean; assets?: StageAssets;
  workshop: WorkshopStatus; workshopHidden?: boolean;
  galleryKey?: string; motion?: 'system' | 'reduce' | 'full'; settingsOpen?: boolean; onOpenSettings?: () => void;
  onBrush: (direction: Direction, duration: number) => ViewTransition | undefined;
  onPaperTimeline: (timeline: TimelineId) => void;
}
const media = '(width < 960px)';
let transitionId = 0;

function useGallery(timeline: TimelineId, index: number, layout: ArtworkLayout, galleryKey: string) {
  const [pool, setPool] = useState<(timeline: PhainonTimeline, layout: ArtworkLayout) => Artwork[]>();
  const [loadError, setLoadError] = useState<string>();
  const [result, setResult] = useState<{ timeline: PhainonTimeline; frame?: Frame; error?: string }>();
  const [retry, setRetry] = useState(0);
  const builtIn = timeline !== 'default';
  useEffect(() => {
    if (!builtIn) return;
    let cancelled = false;
    setLoadError(undefined);
    setPool(undefined);
    setResult(undefined);
    void listPaintings(!!galleryKey).then(list => { if (!cancelled) setPool(() => list); }, cause => {
      if (!cancelled) setLoadError(errorText(cause));
    });
    return () => { cancelled = true; };
  }, [builtIn, retry, galleryKey]);
  useEffect(() => {
    if (timeline === 'default' || !pool) return;
    let cancelled = false;
    void (async () => {
      const list = pool(timeline, layout);
      let error = !list.length ? '图库里没有这条时间线的官图。' : undefined;
      const start = index % list.length;
      for (const [offset, art] of [...list.slice(start), ...list.slice(0, start)].entries()) {
        if (cancelled) return;
        const position = (start + offset) % list.length;
        try {
          const image = await decodeArtwork(art);
          if (!cancelled) setResult({ timeline, frame: { art, image, index: position, count: list.length, timeline }, error });
          return;
        } catch (cause) {
          error = '这幅画没能打开：' + art.file + ' · ' + errorText(cause);
          console.error(error, cause);
        }
      }
      if (!cancelled) setResult({ timeline, error });
    })();
    return () => { cancelled = true; };
  }, [timeline, index, pool, retry, layout, galleryKey]);
  const matching = result?.timeline === timeline ? result : undefined;
  return { candidate: matching?.frame, unavailable: loadError || matching?.error, retry: () => setRetry(n => n + 1) };
}

function Picture({ frame, width, height, narrow }: { frame: Frame; width: number; height: number; narrow: boolean }) {
  const edge = useRef<HTMLCanvasElement>(null);
  const artwork = useRef<HTMLCanvasElement>(null);
  const crop = frameCrop(frame, width, height, narrow);
  useLayoutEffect(() => {
    const nextCrop = frameCrop(frame, width, height, narrow);
    const canvas = artwork.current;
    const bleed = nextCrop.extend ? BLEED : 0;
    const composed = composeArtwork(frame, nextCrop, width, height, bleed);
    if (canvas && composed) {
      canvas.width = composed.width - bleed;
      canvas.height = composed.height;
      canvas.getContext('2d')!.drawImage(composed, -bleed, 0);
    }
    if (edge.current) paintEdge(edge.current, frame, nextCrop, width, height, narrow, composed);
  }, [frame, width, height, narrow]);
  return <>
    <div className="easel-art" data-extended={crop.extend}>
      {crop.extend ? <canvas ref={artwork} role="img" aria-label={frame.art.title} />
        : <img alt={frame.art.title} src={frame.image.src} crossOrigin="anonymous"
          draggable={false} style={{ left: crop.x, top: crop.y, width: crop.width, height: crop.height }} />}
    </div>
    <canvas ref={edge} className="easel-edge" aria-hidden="true" />
  </>;
}

function Brush({ current, incoming, width, height, narrowed, reduced, onBrush, onSettle, onEnd }: {
  current: Frame; incoming: Frame; width: number; height: number; narrowed: boolean; reduced: boolean;
  onBrush: Props['onBrush']; onSettle: () => void; onEnd: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const phase = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onBrush, onSettle, onEnd });
  useLayoutEffect(() => { callbacks.current = { onBrush, onSettle, onEnd }; });
  const direction: Direction = current.timeline === incoming.timeline ? 'painting'
    : incoming.timeline === 'v36_khaslana' ? 'ember' : 'daybreak';
  const duration = reduced ? 200 : direction === 'painting' ? 2400 : 1800;
  useEffect(() => {
    let cancelled = false, completed = false;
    let worker: Worker | undefined;
    let view: ViewTransition | undefined;
    let clock: Animation | undefined, local: Animation | undefined, fade: Animation | undefined;
    let viewEnded = false, inFlight = false, artworkSettled = false;
    let frame = 0, lastSent: number | undefined, lastRaf: number | undefined;
    let firstFrameAt: number, workerClockOffset = 0;
    const mainRafIntervalsMs: number[] = [];
    const id = ++transitionId;
    const layer = phase.current!;
    function sample(now: number) {
      if (lastRaf !== undefined) mainRafIntervalsMs.push(now - lastRaf);
      lastRaf = now;
      const elapsed = viewEnded ? duration : Math.min(duration, Math.max(0, Number(clock!.currentTime ?? 0)));
      if (reduced) {
        if (fade !== clock) fade!.currentTime = elapsed;
        if (elapsed === duration) { finish(performance.now()); return; }
      } else if (!inFlight && elapsed !== lastSent) {
        inFlight = true;
        lastSent = elapsed;
        worker!.postMessage({ type: 'frame', elapsed } satisfies BrushFrame);
      }
      frame = requestAnimationFrame(sample);
    }
    async function begin(generationMs?: number) {
      view = callbacks.current.onBrush(direction, duration);
      if (view) {
        const transition = view;
        const release = () => { if (view === transition) viewEnded = true; };
        void transition.finished.then(release, release);
        try {
          await transition.ready;
          if (cancelled) return;
          clock = document.getAnimations().find(animation =>
            animation instanceof CSSAnimation && animation.animationName === LETTER_SWEEP_CLOCK);
          if (!clock) throw new Error('没有找到信纸转场时钟');
        } catch (cause) {
          if (!cancelled) console.error('信纸转场未能播放', cause);
          transition.skipTransition();
        }
      }
      if (cancelled || completed) return;
      if (reduced) fade = new Animation(new KeyframeEffect(layer, [{ opacity: 0 }, { opacity: 1 }], { duration, fill: 'both' }));
      if (!clock) {
        viewEnded = false;
        view = undefined;
        clock = local = fade ?? new Animation(new KeyframeEffect(null, [], duration));
        clock.play();
      } else if (fade) fade.pause();
      firstFrameAt = performance.now();
      performance.mark('easel:brush:start', { startTime: firstFrameAt, detail: { id, direction, duration, reduced, generationMs, firstFrameAt } });
      frame = requestAnimationFrame(sample);
    }
    function swapArtwork() {
      if (artworkSettled) return;
      artworkSettled = true;
      callbacks.current.onSettle();
      if (direction === 'painting') layer.classList.add('is-settled');
    }
    function settle() {
      completed = true;
      cancelAnimationFrame(frame);
      swapArtwork();
      callbacks.current.onEnd();
    }
    function finish(lastFrameAt: number, report?: Extract<BrushReport, { type: 'end' }>) {
      const elapsedMs = lastFrameAt - firstFrameAt;
      performance.mark('easel:brush:end', { startTime: lastFrameAt,
        detail: { id, direction, ...report, firstFrameAt, lastFrameAt, elapsedMs, mainRafIntervalsMs } });
      performance.measure('easel:brush:' + direction, { start: firstFrameAt, end: lastFrameAt, detail: { id, reduced } });
      settle();
    }
    const abort = (message: string) => {
      console.error('画架覆笔失败：' + message);
      performance.mark('easel:brush:error', { detail: { id, direction, message } });
      view?.skipTransition();
      settle();
    };
    const cleanup = () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (!completed) view?.skipTransition();
      local?.cancel();
      if (fade !== local) fade?.cancel();
      worker?.terminate();
    };
    if (reduced) { void begin(); return cleanup; }
    async function paintingPayload() {
      const crop = frameCrop(incoming, width, height, narrowed);
      const picture = await createImageBitmap(composeArtwork(incoming, crop, width, height) ?? incoming.image);
      return { direction: 'painting' as const, picture, width, height,
        crop: crop.extend ? { x: 0, y: 0, width, height } : crop,
        fx: (crop.x + incoming.art.fx * crop.width) / width,
        fy: (crop.y + incoming.art.fy * crop.height) / height };
    }
    async function startWorker() {
      if (cancelled) return;
      const payload = direction === 'painting' ? await paintingPayload() : { direction, narrow: narrowed };
      if (cancelled) {
        if (payload.direction === 'painting') payload.picture.close();
        return;
      }
      worker = new Worker(new URL('./EaselBrush.worker.ts', import.meta.url), { type: 'module' });
      const surface = canvas.current!.transferControlToOffscreen();
      worker.onmessage = ({ data }: MessageEvent<BrushReport>) => {
        if (data.type === 'ready') {
          workerClockOffset = data.timeOrigin - performance.timeOrigin;
          void begin(data.generationMs);
        } else if (data.type === 'frame') {
          inFlight = false;
          layer.dataset.brushProgress = String(data.elapsed / duration);
          if (data.settled) swapArtwork();
        } else {
          layer.dataset.brushProgress = '1';
          finish(data.lastFrameAt + workerClockOffset, data);
        }
      };
      worker.onerror = event => abort(event.message);
      const transfer = payload.direction === 'painting' ? [surface, payload.picture] : [surface];
      worker.postMessage({ ...payload, canvas: surface, duration } satisfies BrushRequest, transfer);
    }
    void Promise.resolve().then(startWorker).catch(cause => { if (!cancelled) abort(errorText(cause)); });
    return cleanup;
  }, [incoming, direction, duration, reduced, width, height, narrowed]);
  return <div ref={phase} className={'easel-brush' + (reduced ? ' reduced' : '')}
    data-brush-artwork={incoming.art.file} aria-hidden="true">
    {reduced ? <Picture frame={incoming} width={width} height={height} narrow={narrowed} />
      : <canvas ref={canvas} width={Math.ceil(width / 2)} height={Math.ceil(height / 2)} />}
  </div>;
}

export function Easel({ timeline, paused, assets, workshop, workshopHidden, onBrush, onPaperTimeline,
  galleryKey = '', motion = 'system', settingsOpen, onOpenSettings, onAssetsChanged }: Props) {
  const [indices, setIndices] = useState({ pre34: 0, v36_khaslana: 0 });
  const [pinned, setPinned] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const [hovered, setHovered] = useState(false);
  const work = useWorkshopStage(workshop, hovered);
  const [choice, setChoice] = useState<{ stage: 'character' | 'workshop' | 'artwork'; session?: string; working: boolean; cue: WorkshopStatus['pixel'] }>();
  const [characterStatus, setCharacterStatus] = useState<StageStatus>('loading');
  const working = !!work && !work.resting;
  const validChoice = choice?.session === workshop.session
    && !(choice?.stage === 'character' && !choice.working && working)
    && !(choice?.stage === 'workshop' && !choice.working && workshop.pixel?.pixel_state === 'DISCUSSING' && choice.cue !== workshop.pixel)
    ? choice?.stage : undefined;
  useEffect(() => {
    if (choice && !validChoice) setChoice(undefined);
    else if (choice?.working && !working) setChoice({ ...choice, working: false });
  }, [choice, validChoice, working]);
  const selectedStage = validChoice ?? (work ? 'workshop' : 'character');
  const suspended = hidden || !!workshopHidden || !!settingsOpen;
  const showWork = selectedStage === 'workshop' && !suspended;
  const partner = useStagePartner(assets, timeline, showWork, workshop.session);
  const showCharacter = !partner.away && selectedStage === 'character' && !!assets?.pmx_url;
  const choose = (stage: 'character' | 'workshop' | 'artwork') => {
    setChoice(stage === 'character' && !work ? undefined
      : { stage, session: workshop.session, working, cue: workshop.pixel });
  };
  const [systemMotion, setSystemMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const reduced = motion === 'system' ? systemMotion : motion === 'reduce';
  const [size, setSize] = useState({ width: 0, height: 0, narrow: false });
  const area = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState<Frame>();
  const [transition, setTransition] = useState<{ previous: Frame; next: Frame }>();
  const layout = artworkLayout(size.width, size.height, size.narrow);
  const { candidate, unavailable, retry } = useGallery(timeline, timeline === 'default' ? 0 : indices[timeline], layout, galleryKey);
  useEffect(() => { setVisible(undefined); setTransition(undefined); }, [galleryKey]);
  const advance = () => {
    if (timeline !== 'default' && visible) setIndices(values => ({ ...values, [timeline]: visible.index + 1 }));
  };
  useLayoutEffect(() => {
    const element = area.current!;
    const measure = () => {
      const bounds = element.getBoundingClientRect();
      const next = { width: bounds.width, height: bounds.height, narrow: matchMedia(media).matches };
      setSize(old => old.width === next.width && old.height === next.height && old.narrow === next.narrow ? old : next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setSystemMotion(query.matches);
    const visibility = () => setHidden(document.hidden);
    query.addEventListener('change', update);
    document.addEventListener('visibilitychange', visibility);
    return () => { query.removeEventListener('change', update); document.removeEventListener('visibilitychange', visibility); };
  }, []);
  useEffect(() => {
    if (timeline === 'default' || (!candidate && unavailable)) { setVisible(undefined); setTransition(undefined); return; }
    if (transition && transition.next.timeline !== timeline) { setTransition(undefined); return; }
    if (!candidate || candidate === visible || transition || hidden) return;
    if (visible) {
      if (visible.art.file === candidate.art.file && visible.timeline === candidate.timeline) return;
      setTransition({ previous: visible, next: candidate });
    } else setVisible(candidate);
  }, [timeline, candidate, hidden, transition, visible, unavailable]);
  useEffect(() => {
    if (timeline === 'default' || pinned || paused || work || showWork || (showCharacter && characterStatus !== 'error') || hidden || reduced || transition || !visible || visible.count < 2) return;
    const timer = window.setTimeout(() => setIndices(values => ({ ...values, [timeline]: visible.index + 1 })), 150_000);
    return () => window.clearTimeout(timer);
  }, [timeline, pinned, paused, !!work, showWork, showCharacter, characterStatus, hidden, reduced, transition, visible]);
  const frame = timeline === 'default' ? undefined : visible;
  const active = transition?.next.timeline === timeline ? transition : undefined;
  // 转场前画好新画和纸边，换画时只交换可见性。
  const nextTimelineFrame = active && active.next.timeline !== active.previous.timeline ? active.next : undefined;
  const pictures = nextTimelineFrame && nextTimelineFrame !== frame ? [frame, nextTimelineFrame] : [frame];
  const settledTimeline = frame?.timeline ?? (timeline === 'default' || unavailable ? timeline : undefined);
  useLayoutEffect(() => { if (settledTimeline) onPaperTimeline(settledTimeline); }, [settledTimeline, onPaperTimeline]);
  return <section className="easel" ref={area} inert={settingsOpen} aria-label="画架" data-artwork={frame?.art.file} data-pinned={pinned || undefined}
    data-artwork-timeline={frame?.timeline ?? timeline} data-stage={showWork ? 'workshop' : showCharacter && characterStatus === 'ready' ? '3d' : 'artwork'}
    data-suspended={suspended || undefined} data-reduced={reduced || undefined}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
    {!frame ? <div className="easel-empty" aria-hidden="true" /> : null}
    {!!size.width && !!size.height && pictures.map(picture => picture ?
      <div key={picture.timeline + ':' + picture.art.file} hidden={picture !== frame}>
        <Picture frame={picture} width={size.width} height={size.height} narrow={size.narrow} />
      </div> : null)}
    {active && size.width && size.height ? <Brush key={active.next.timeline + ':' + active.next.art.file + ':' + size.width + ':' + size.height + ':' + reduced}
      current={active.previous} incoming={active.next} width={size.width} height={size.height} narrowed={size.narrow} reduced={reduced}
      onBrush={onBrush} onSettle={() => setVisible(active.next)} onEnd={() => setTransition(undefined)} /> : null}
    {showCharacter ? <EaselStage onAssetsChanged={onAssetsChanged} url={assets!.pmx_url!} assets={assets!} session={workshop.session}
      timeline={timeline} suspended={suspended || !!active}
      reduced={reduced} onStatusChange={setCharacterStatus} onOpenSettings={onOpenSettings} /> : null}
    {showWork ? <Workshop {...(work ?? { state: 'CELEBRATE', resting: true })} status={workshop} /> : null}
    {!partner.away && !showWork && !showCharacter ? <EaselCaption assets={assets} frame={frame} unavailable={unavailable} retry={retry} pinned={pinned}
      togglePin={() => setPinned(value => !value)} advance={advance} advancing={!!active} onOpenSettings={onOpenSettings} /> : null}
    {partner.away && <div className="easel-label easel-caption stage-partner-recall" role="status">
      <button type="button" disabled={partner.busy} onClick={() => void partner.recall()}>白厄在桌面上 · 请他回来</button>
    </div>}
    <div className="easel-label easel-stage-picker" role="group" aria-label="选择画架舞台">
      {partner.error && <span role="alert">伙伴窗：{partner.error}</span>}
      {showCharacter && characterStatus === 'ready' && <button type="button" onClick={() => void partner.open()}>
        移到桌面
      </button>}
      {!partner.away && selectedStage !== 'character' ? <button type="button" onClick={() => choose('character')}>
        {working ? '看看白厄' : '回到白厄身边'}
      </button> : null}
      {selectedStage !== 'workshop' ? <button type="button" onClick={() => choose('workshop')}>
        {working ? '回工坊' : '去工坊看看'}
      </button> : null}
      {selectedStage !== 'artwork' ? <button type="button" onClick={() => choose('artwork')}>只看画</button> : null}
    </div>
  </section>;
}

function EaselCaption({ assets, frame, unavailable, retry, pinned, togglePin, advance, advancing, onOpenSettings }: {
  assets?: StageAssets; frame?: Frame; unavailable?: string; retry: () => void;
  pinned: boolean; togglePin: () => void; advance: () => void; advancing: boolean; onOpenSettings?: () => void;
}) {
  const unconfigured = !!assets && !assets.pmx_url;
  const error = unavailable;
  if (!frame && !error && !unconfigured) return null;
  return <div className="easel-label easel-caption" data-error={error ? '' : undefined}>
    {error ? <span role="status" title={error}>{error}</span>
      : unconfigured ? <span>还没有设置 3D 模型 · <button type="button" data-setup onClick={onOpenSettings}>去设置</button></span>
      : frame ? <span>{frame.art.title} <small>{frame.index + 1} / {frame.count}</small></span> : null}
    {error ? <button type="button" aria-label="重试" title="重试" onClick={retry}><RotateCw size={15} /></button> : null}
    {frame && frame.count > 1 ? <>
      <button aria-label={pinned ? '取消留住这幅' : '留住这幅'} title={pinned ? '取消固定，恢复自动换画' : '固定这幅画，暂停自动换画'} aria-pressed={pinned} onClick={togglePin}><Pin size={14} /></button>
      <button aria-label="换一幅" title="换一幅" onClick={advance} disabled={advancing}><ArrowRight size={14} /></button>
    </> : null}
  </div>;
}
