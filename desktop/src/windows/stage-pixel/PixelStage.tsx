import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import './stage.css';
import type { WorkshopStatus } from './workshop';
import { StageInteractions, type InteractionFrame } from './interaction/StageInteractions';
import type { CharacterAtlas } from './engine/scene';
import type { TimelineId } from '../../shared/protocol';
import type { PixelRenderer } from './engine/renderer';

interface Props {
  timeline: TimelineId;
  reduced: boolean;
  visible: boolean;
  suspended: boolean;
  requested: boolean;
  onPrepared: (stage: Pick<PixelRenderer, 'capture'> | undefined) => void;
  character?: CharacterAtlas;
  workshop: WorkshopStatus;
}

export function PixelStage({ timeline, reduced, visible, suspended, requested, onPrepared, character, workshop }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const renderer = useRef<PixelRenderer | undefined>(undefined);
  const [error, setError] = useState('');
  const active = visible && !suspended;
  const retaining = requested || active;
  const [loaded, setLoaded] = useState(retaining);
  const [attempt, setAttempt] = useState(0);
  const [frame, onFrame] = useState<InteractionFrame | null>(null);
  const reportError = useCallback((cause: unknown) => {
    console.error('像素工坊加载或绘制失败', cause);
    renderer.current?.stop();
    setError(String(cause));
    onPrepared(undefined);
  }, [onPrepared]);
  const current = useRef({ timeline, reduced, visible: active, workshop, onFrame, onError: reportError });
  useLayoutEffect(() => { current.current = { timeline, reduced, visible: active, workshop, onFrame, onError: reportError }; });

  useEffect(() => {
    if (retaining) {
      setLoaded(true);
      return;
    }
    const timer = window.setTimeout(() => setLoaded(false), 600_000);
    return () => clearTimeout(timer);
  }, [retaining]);

  const manifestUrl = character?.manifestUrl;
  const imageUrl = character?.imageUrl;
  const characterId = workshop.characterId;
  useLayoutEffect(() => {
    if (!loaded) return;
    let disposed = false;
    const element = host.current!;
    const lost = (event: Event) => {
      event.preventDefault();
      reportError(new Error('显卡上下文丢失：' + ((event as WebGLContextEvent).statusMessage || 'WebGL')));
    };
    element.addEventListener('webglcontextlost', lost, true);
    import('./engine/renderer').then(async ({ createRenderer }) => {
      if (disposed) return;
      const stage = await createRenderer(element, () => current.current,
        manifestUrl ? { manifestUrl, imageUrl } : undefined, undefined, characterId);
      if (disposed) stage.destroy();
      else {
        renderer.current = stage;
        setError('');
        onPrepared(stage);
        if (current.current.visible) stage.start();
      }
    }).catch(reason => { if (!disposed) reportError(reason); });
    return () => {
      disposed = true;
      element.removeEventListener('webglcontextlost', lost, true);
      onPrepared(undefined);
      renderer.current?.destroy();
      renderer.current = undefined;
    };
  }, [loaded, attempt, manifestUrl, imageUrl, characterId, workshop.session, onPrepared, reportError]);

  useLayoutEffect(() => {
    if (active && !error) renderer.current?.start();
    else renderer.current?.stop();
  }, [active, error]);

  return <>
    <div className="pixel-room-viewport" hidden={!requested && !visible} style={{ visibility: visible ? undefined : 'hidden' }}>
      <div ref={host} className="pixel-room-canvas" hidden={!!error} />
      {active && !error && <StageInteractions frame={frame} pixel={workshop.events.machineCue(workshop.session, workshop.pixel)} text={workshop.events.text(workshop.session)}
        onFocusInput={workshop.focusInput} onFocusApproval={workshop.approval} onOpenError={workshop.openFailure}
        onWave={() => renderer.current?.wave()} onNuzzle={() => renderer.current?.nuzzle()} />}
    </div>
    {requested && error && <div className="easel-label" data-error role="status">
      <span>{error}</span>
      <button onClick={() => { setError(''); setAttempt(value => value + 1); }}>重试</button>
    </div>}
  </>;
}
