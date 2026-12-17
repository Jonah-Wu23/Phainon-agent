import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useStagePartner, type PartnerLocation } from '../stage-3d/easel/useStagePartner';
import { ArrowRight, Pin, RotateCw } from 'lucide-react';
import { errorText } from '../../shared/protocol';
import { observeWindowVisibility } from '../../shared/window-visibility';
import type { PhainonTimeline, StageAssets, TimelineId } from '../../shared/protocol';
import { artworkLayout, composeArtwork, decodeArtwork, frameCrop, listPaintings } from './EaselArtwork';
import type { Artwork, ArtworkLayout, Frame } from './EaselArtwork';
import { viewport } from '../stage-pixel/engine/camera';
import { paperEdgeMask } from '../stage-pixel/engine/paper-edge';
import type { BrushFrame, BrushReport, BrushRequest, Direction } from './EaselBrush.worker';
import { LETTER_SWEEP_CLOCK } from './EaselPaper';
import { EaselStage, type StageStatus } from '../stage-3d/easel/EaselStage';
import { PixelStage } from '../stage-pixel/PixelStage';
import { hasGallery } from '../../shared/protocol';
import { painting } from './Album';
import { useWorkshopStage, type WorkshopStatus } from '../stage-pixel/workshop';
import type { PixelRenderer, WorkshopPreview } from '../stage-pixel/engine/renderer';
import { assetUrl } from './avatar-paint';
import { TornPaperEdge } from './TornPaperEdge';
import landscapeUrl from './plein-air.svg';
import './easel-landscape.css';

interface Props {
  onAssetsChanged: () => void;
  timeline: TimelineId; paused: boolean; assets?: StageAssets;
  workshop: WorkshopStatus; workshopHidden?: boolean; powerSaver?: boolean;
  partnerActiveDuringWork?: boolean; onPartnerLocation: (location: PartnerLocation) => void;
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
  const builtIn = hasGallery(timeline);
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
    if (!hasGallery(timeline) || !pool) return;
    let cancelled = false;
    void (async () => {
      const list = pool(timeline, layout);
      let error = !list.length && galleryKey ? '图库里没有这条时间线的官图。' : undefined;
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
  const artwork = useRef<HTMLCanvasElement>(null);
  const crop = useMemo(() => frameCrop(frame, width, height, narrow), [frame, width, height, narrow]);
  useLayoutEffect(() => {
    const canvas = artwork.current;
    if (!canvas) return;
    const composed = composeArtwork(frame, crop, width, height);
    if (!composed) return;
    canvas.width = composed.width;
    canvas.height = composed.height;
    canvas.getContext('2d')!.drawImage(composed, 0, 0);
  }, [frame, crop, width, height]);
  return <div className="easel-art" data-extended={crop.extend}>
    {crop.extend ? <canvas ref={artwork} role="img" aria-label={frame.art.title} />
      : <img alt={frame.art.title} src={frame.image.src} crossOrigin="anonymous"
        draggable={false} style={{ left: crop.x, top: crop.y, width: crop.width, height: crop.height }} />}
  </div>;
}

type StageSwitch = { intoWorkshop: true; preview: WorkshopPreview } | { intoWorkshop: false; frame?: Frame };

function Brush({ current, incoming, stage, width, height, narrowed, reduced, overWorkshop, onBrush, onSettle, onEnd }: {
  current?: Frame; incoming?: Frame; stage?: StageSwitch; width: number; height: number;
  narrowed: boolean; reduced: boolean; overWorkshop?: boolean;
  onBrush: Props['onBrush']; onSettle: () => void; onEnd: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = useRef<HTMLCanvasElement>(null);
  const preview = stage?.intoWorkshop ? stage.preview : undefined;
  const phase = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onBrush, onSettle, onEnd });
  useLayoutEffect(() => { callbacks.current = { onBrush, onSettle, onEnd }; });
  const direction: Direction = stage || current?.timeline === incoming?.timeline ? 'painting'
    : incoming?.timeline === 'v36_khaslana' ? 'ember' : 'daybreak';
  const dissolve = reduced || (!incoming && !preview);
  const duration = dissolve ? 200 : stage ? (narrowed ? 1200 : 1600) : direction === 'painting' ? 2400 : 1800;
  useLayoutEffect(() => {
    const surface = still.current;
    if (!surface || !preview) return;
    try {
      const context = surface.getContext('2d');
      if (!context) throw new Error('无法创建覆笔预览画布');
      context.drawImage(preview.picture, 0, 0);
    } catch (cause) {
      console.error('画架覆笔预览失败', cause);
      callbacks.current.onSettle();
      callbacks.current.onEnd();
    }
  }, [dissolve, preview]);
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
      if (dissolve) {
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
      if (dissolve) fade = new Animation(new KeyframeEffect(layer, [{ opacity: 0 }, { opacity: 1 }], { duration, fill: 'both' }));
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
    if (dissolve) { void begin(); return cleanup; }
    async function paintingPayload() {
      if (preview) return {
        direction: 'painting' as const, picture: await createImageBitmap(preview.picture), width, height,
        crop: { x: 0, y: 0, width, height }, fx: preview.fx, fy: preview.fy,
      };
      if (!incoming) throw new Error('缺少覆笔转场画面');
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
  }, [incoming, preview, direction, duration, reduced, dissolve, width, height, narrowed]);
  return <div ref={phase} className={'easel-brush' + (dissolve ? ' reduced' : '')}
    data-brush-artwork={incoming?.art.file} data-stage-brush={stage ? (stage.intoWorkshop ? 'workshop' : 'artwork') : undefined}
    aria-hidden="true">
    {dissolve ? preview
      ? <canvas ref={still} width={preview.picture.width} height={preview.picture.height} style={{ imageRendering: 'pixelated' }} />
      : incoming ? (!overWorkshop && <Picture frame={incoming} width={width} height={height} narrow={narrowed} />)
        : <div className="easel-empty" />
      : <canvas ref={canvas} width={Math.ceil(width / 2)} height={Math.ceil(height / 2)} />}
  </div>;
}

export function Easel({ timeline, paused, assets, workshop, workshopHidden, powerSaver, onBrush, onPaperTimeline,
  galleryKey = '', motion = 'system', settingsOpen, onOpenSettings, onAssetsChanged, partnerActiveDuringWork, onPartnerLocation }: Props) {
  const [indices, setIndices] = useState({ pre34: 0, v36_khaslana: 0 });
  const [pinned, setPinned] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const [hovered, setHovered] = useState(false);
  const work = useWorkshopStage(workshop, hovered);
  const [artworkChoice, setArtworkChoice] = useState<{ session?: string }>();
  const artworkOnly = !!artworkChoice && artworkChoice.session === workshop.session;
  useEffect(() => { setArtworkChoice(undefined); }, [workshop.session]);
  const suspended = hidden || !!workshopHidden || !!settingsOpen;
  const wantsWork = !powerSaver && !artworkOnly && work.shown;
  const [workshopRenderer, setWorkshopRenderer] = useState<Pick<PixelRenderer, 'capture'>>();
  const [onWorkshop, setOnWorkshop] = useState(false);
  const [stageSwitch, setStageSwitch] = useState<StageSwitch>();
  const [characterStatus, setCharacterStatus] = useState<StageStatus>('loading');
  const [stageReleased, setStageReleased] = useState(false);
  const [releaseError, setReleaseError] = useState<string>();
  const showWork = !powerSaver && onWorkshop && !!workshopRenderer;
  const partner = useStagePartner(assets, timeline, wantsWork || showWork, workshop.session, powerSaver, partnerActiveDuringWork);
  useLayoutEffect(() => onPartnerLocation(partner.location), [partner.location, onPartnerLocation]);
  const showCharacter = !partner.away && !powerSaver && !artworkOnly && !wantsWork && !showWork && !!assets?.pmx_url;
  useEffect(() => {
    setStageReleased(false);
    setReleaseError(undefined);
    if (!wantsWork || !partner.canRenderWorkshop) return;
    let cancelled = false;
    // 先释放主窗的 3D Worker，再让工坊创建渲染器并绘制首帧。
    void import('../stage-3d/scene/StageScene').then(module => module.awaitStageReleased()).then(() => {
      if (!cancelled) setStageReleased(true);
    }, cause => {
      console.error('无法切换到麦田小屋', cause);
      if (!cancelled) setReleaseError(errorText(cause));
    });
    return () => { cancelled = true; };
  }, [wantsWork, partner.canRenderWorkshop]);
  const [systemMotion, setSystemMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const reduced = motion === 'system' ? systemMotion : motion === 'reduce';
  const [size, setSize] = useState({ width: 0, height: 0, narrow: false, dpr: window.devicePixelRatio });
  const edgeStyle = useMemo(() => {
    if (!size.width || !size.height) return;
    const view = viewport(size.width, size.height, size.dpr, size.narrow);
    const pixel = view.scale / view.dpr;
    return {
      '--easel-paper-edge': paperEdgeMask(view.width, view.height, pixel, view.narrow),
      '--easel-paper-edge-size': view.width * pixel + 'px ' + view.height * pixel + 'px',
    } as CSSProperties;
  }, [size]);
  const area = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState<Frame>();
  const [transition, setTransition] = useState<{ previous: Frame; next: Frame }>();
  const layout = artworkLayout(size.width, size.height, size.narrow);
  const { candidate, unavailable, retry } = useGallery(timeline, hasGallery(timeline) ? indices[timeline] : 0, layout, galleryKey);
  useEffect(() => { setVisible(undefined); setTransition(undefined); }, [galleryKey]);
  const advance = () => {
    if (timeline !== 'default' && visible) setIndices(values => ({ ...values, [timeline]: visible.index + 1 }));
  };
  useLayoutEffect(() => {
    const element = area.current!;
    const measure = () => {
      const bounds = element.getBoundingClientRect();
      const next = { width: bounds.width, height: bounds.height, narrow: matchMedia(media).matches,
        dpr: window.devicePixelRatio };
      setSize(old => old.width === next.width && old.height === next.height && old.narrow === next.narrow && old.dpr === next.dpr
        ? old : next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setSystemMotion(query.matches);
    query.addEventListener('change', update);
    const stop = observeWindowVisibility(visible => setHidden(!visible));
    return () => { query.removeEventListener('change', update); stop(); };
  }, []);
  useEffect(() => {
    if (!hasGallery(timeline) || (!candidate && unavailable)) { setVisible(undefined); setTransition(undefined); return; }
    if (transition && transition.next.timeline !== timeline) { setTransition(undefined); return; }
    if (!candidate || candidate === visible || transition || hidden) return;
    if (visible) {
      if (visible.art.file === candidate.art.file && visible.timeline === candidate.timeline) return;
      setTransition({ previous: visible, next: candidate });
    } else setVisible(candidate);
  }, [timeline, candidate, hidden, transition, visible, unavailable]);
  useEffect(() => {
    if (timeline === 'default' || pinned || paused || wantsWork || showWork || (showCharacter && characterStatus !== 'error') || hidden || reduced || transition || !visible || visible.count < 2) return;
    const timer = window.setTimeout(() => setIndices(values => ({ ...values, [timeline]: visible.index + 1 })), 150_000);
    return () => window.clearTimeout(timer);
  }, [timeline, pinned, paused, wantsWork, showWork, showCharacter, characterStatus, hidden, reduced, transition, visible]);
  const frame = hasGallery(timeline) ? visible : undefined;
  const active = transition?.next.timeline === timeline ? transition : undefined;
  const canSwitchStage = !!size.width && !!size.height && !suspended && !powerSaver && !active;
  useLayoutEffect(() => {
    if (!workshopRenderer || powerSaver) setOnWorkshop(false);
    if (!canSwitchStage || !workshopRenderer || (stageSwitch && stageSwitch.intoWorkshop !== wantsWork)) {
      if (stageSwitch) setStageSwitch(undefined);
      return;
    }
    if (stageSwitch || wantsWork === showWork) return;
    if (wantsWork) {
      if (!stageReleased || !partner.canRenderWorkshop) return;
      const preview = workshopRenderer.capture();
      if (preview) setStageSwitch({ intoWorkshop: true, preview });
    } else setStageSwitch({ intoWorkshop: false, frame });
  }, [canSwitchStage, frame, partner.canRenderWorkshop, powerSaver, showWork, stageReleased, stageSwitch, wantsWork, workshopRenderer]);
  // 转场前画好新画和纸边，换画时只交换可见性。
  const nextTimelineFrame = active && active.next.timeline !== active.previous.timeline ? active.next : undefined;
  const pictures = nextTimelineFrame && nextTimelineFrame !== frame ? [frame, nextTimelineFrame] : [frame];
  const settledTimeline = frame?.timeline ?? (!hasGallery(timeline) || unavailable ? timeline : undefined);
  useLayoutEffect(() => { if (settledTimeline) onPaperTimeline(settledTimeline); }, [settledTimeline, onPaperTimeline]);
  const pixel = !assets?.pack.builtin && assets?.pixel;
  const manifestUrl = pixel ? assetUrl(pixel.manifest_url) : undefined;
  const stageActions = <>
      {partner.away && <button className="stage-partner-recall" type="button" disabled={partner.busy} onClick={() => void partner.recall()}>{assets?.pack.name}在桌面上 · 请他回来</button>}
      {partner.error && <span role="alert">伙伴窗：{partner.error}</span>}
      {releaseError && <span role="alert">无法切换到麦田小屋：{releaseError}</span>}
      {!suspended && showCharacter && characterStatus === 'ready' && <button type="button" onClick={() => void partner.open()}>
        移到桌面
      </button>}
      {!suspended && !powerSaver && artworkOnly && !partner.away && <button type="button" onClick={() => {
        if (work.shown) work.visit();
        setArtworkChoice(undefined);
      }}>近一点看他</button>}
      {!suspended && !powerSaver && workshop.connected && workshop.session && <button type="button" className="pixel-visit" onClick={() => {
        if (!artworkOnly || !work.shown) work.visit();
        setArtworkChoice(undefined);
      }}>{artworkOnly ? '去工坊看看' : work.label}</button>}
      {!suspended && !powerSaver && !artworkOnly && <button type="button" onClick={() => setArtworkChoice({ session: workshop.session })}>只看画</button>}
  </>;

  return <section className="easel" ref={area} style={edgeStyle} inert={settingsOpen} aria-label="画架" data-artwork={frame?.art.file} data-pinned={pinned || undefined}
    data-artwork-timeline={frame?.timeline ?? timeline} data-stage={showWork ? 'workshop' : showCharacter && characterStatus === 'ready' ? '3d' : 'artwork'}
    data-suspended={suspended || undefined} data-reduced={reduced || undefined}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
    <div hidden={showWork}>
      {!frame ? <div className="easel-empty" aria-hidden="true">{hasGallery(timeline) ? <img className="easel-landscape" src={landscapeUrl} alt="" /> :
        assets && painting(assets.character_id) && <img className="easel-landscape" src={painting(assets.character_id)} alt="" />}</div> : null}
      {!!size.width && !!size.height && pictures.map(picture => picture ?
        <div key={picture.timeline + ':' + picture.art.file} hidden={picture !== frame}>
          <Picture frame={picture} width={size.width} height={size.height} narrow={size.narrow} />
        </div> : null)}
    </div>
    {showCharacter ? <EaselStage actions={stageActions} onAssetsChanged={onAssetsChanged} url={assets!.pmx_url!} assets={assets!} session={workshop.session}
      timeline={timeline} suspended={suspended || !!active || !!stageSwitch}
      reduced={reduced} onStatusChange={setCharacterStatus} onOpenSettings={onOpenSettings} /> : null}
    {!powerSaver ? <PixelStage workshop={workshop} timeline={frame?.timeline ?? timeline} reduced={reduced} visible={showWork}
      suspended={suspended || !wantsWork || !partner.canRenderWorkshop || !!active} requested={wantsWork && partner.canRenderWorkshop && stageReleased && !suspended}
      onPrepared={setWorkshopRenderer}
      character={manifestUrl && pixel ? { manifestUrl, imageUrl: assetUrl(pixel.sheet_url) } : undefined} /> : null}
    {canSwitchStage && stageSwitch ? <Brush key={'stage:' + stageSwitch.intoWorkshop + ':' + size.width + ':' + size.height + ':' + reduced}
      stage={stageSwitch} incoming={stageSwitch.intoWorkshop ? undefined : stageSwitch.frame}
      width={size.width} height={size.height} narrowed={size.narrow} reduced={reduced}
      onBrush={onBrush} onSettle={() => setOnWorkshop(stageSwitch.intoWorkshop)} onEnd={() => setStageSwitch(undefined)} /> : null}
    {active && size.width && size.height ? <div hidden={showWork && !nextTimelineFrame}>
      <Brush key={active.next.timeline + ':' + active.next.art.file + ':' + size.width + ':' + size.height + ':' + reduced}
        current={active.previous} incoming={active.next} width={size.width} height={size.height} narrowed={size.narrow} reduced={reduced}
        overWorkshop={showWork} onBrush={onBrush} onSettle={() => setVisible(active.next)} onEnd={() => setTransition(undefined)} />
    </div> : null}
    {size.width > 0 && size.height > 0 && <TornPaperEdge length={size.narrow ? size.width : size.height} narrow={size.narrow} />}
    {!showCharacter && <div className="easel-label easel-stage-picker" role="group" aria-label="选择画架舞台">
      {!partner.away && !showWork && !wantsWork && <EaselCaption assets={assets} frame={frame} unavailable={unavailable} retry={retry} pinned={pinned}
        togglePin={() => setPinned(value => !value)} advance={advance} advancing={!!active} onOpenSettings={onOpenSettings} />}
      {stageActions}
    </div>}
  </section>;
}

function EaselCaption({ assets, frame, unavailable, retry, pinned, togglePin, advance, advancing, onOpenSettings }: {
  assets?: StageAssets; frame?: Frame; unavailable?: string; retry: () => void;
  pinned: boolean; togglePin: () => void; advance: () => void; advancing: boolean; onOpenSettings?: () => void;
}) {
  const unconfigured = !!assets && !assets.pmx_url;
  const error = unavailable;
  if (!frame && !error && !unconfigured) return null;
  return <div className="easel-caption" data-error={error ? '' : undefined}>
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
