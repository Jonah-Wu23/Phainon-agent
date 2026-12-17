import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { RotateCw, Scan } from 'lucide-react';
import type { Framing } from '../scene/framing';
import { assetUrl } from '../../main/avatar-paint';
import type { StageAssets } from '../../../shared/protocol';
import { errorText, request } from '../../../shared/protocol';
import type { StageTouchInput } from '../../../shared/protocol';
import { useStageSignals } from './useStageSignals';
import { Wardrobe } from './Wardrobe';
import { StageBrush } from './StageBrush';
import './easel-stage.css';

export type StageStatus = 'loading' | 'ready' | 'error';

interface Props {
  actions: ReactNode;
  onAssetsChanged: () => void;
  url: string;
  timeline: string;
  assets: StageAssets;
  session?: string;
  suspended: boolean;
  reduced: boolean;
  onStatusChange: (status: StageStatus) => void;
  onOpenSettings?: () => void;
}

class StageBoundary extends Component<{ children: ReactNode; onError: (error: Error) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('3D 舞台组件异常', error, info.componentStack);
    this.props.onError(error);
  }
  render() { return this.state.failed ? null : this.props.children; }
}

export function EaselStage(props: Props) {
  const [attempt, setAttempt] = useState(0);
  const [drawer, setDrawer] = useState(false);
  return <>
    <StageAttempt key={JSON.stringify([props.session, props.assets.character_id, props.assets.theme_id, props.url, props.timeline, attempt])} {...props} drawer={drawer}
      retry={() => setAttempt(value => value + 1)} />
    <Wardrobe assets={props.assets} open={drawer} onOpen={setDrawer} onChange={props.onAssetsChanged} />
  </>;
}

function StageAttempt({ actions, url, timeline, assets, session, suspended, reduced, onStatusChange, onOpenSettings, retry, drawer }: Props & { retry: () => void; drawer: boolean }) {
  const signals = useStageSignals(session);
  const [eco, setEco] = useState(false);
  type Shot = Framing | 'auto';
  const name = assets.pack.name;
  const presets = assets.pack.theme.tokens.stage;
  const lighting = presets
    ? (assets.theme_id === presets.dark.id ? presets.dark.lighting : presets.light.lighting)
    : (timeline === 'v36_khaslana' ? 'dawncloud_blaze' : 'elysiae_noon');
  const [framing, setFraming] = useState<Shot>(presets?.shot ?? 'full');
  const labels = { full: '全身', half: '半身', bust: '胸像', auto: '自动取景' };
  const next: Record<Shot, Shot> = { full: 'half', half: 'bust', bust: 'auto', auto: 'full' };
  const shot = drawer ? 'full' : framing === 'auto' ? undefined : framing;
  const mounted = useRef(false);
  const [touchError, setTouchError] = useState<string>();
  const touch = useCallback((fact: StageTouchInput) => {
    if (!mounted.current || !session || suspended) return;
    setTouchError(undefined);
    void request('interaction.3d.touch', { ...fact, conversation_id: session, character_id: assets.character_id })
      .catch(cause => {
        console.error('画架触摸未送达', cause);
        if (mounted.current) setTouchError(errorText(cause));
      });
  }, [session, assets.character_id, suspended]);
  const firstFrame = useRef<ImageBitmap | undefined>(undefined);
  const [Scene, setScene] = useState<typeof import('../scene/StageScene')['StageScene']>();
  const [error, setError] = useState<Error>();
  const [progress, setProgress] = useState<number>();
  const [snapshot, setSnapshot] = useState<ImageBitmap>();
  const [shown, setShown] = useState(false);
  const failed = useCallback((cause: Error) => {
    if (!mounted.current) return;
    console.error('3D 舞台载入或渲染失败', cause);
    setError(cause);
    setShown(false);
  }, []);
  const releaseFrame = useCallback(() => {
    firstFrame.current?.close();
    firstFrame.current = undefined;
  }, []);
  const ready = useCallback((image: ImageBitmap) => {
    if (!mounted.current) { image.close(); return; }
    releaseFrame();
    firstFrame.current = image;
    setShown(false);
    setSnapshot(image);
  }, [releaseFrame]);
  const reportProgress = useCallback((fraction: number) => {
    if (!mounted.current || !Number.isFinite(fraction)) return;
    setShown(false);
    setSnapshot(undefined);
    setProgress(Math.max(0, Math.min(1, fraction)));
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    let cancelled = false;
    if (!assetUrl(url)) failed(new Error('3D 模型地址不在已授权的素材范围内'));
    else void import('../scene/StageScene').then(module => {
      if (!cancelled) setScene(() => module.StageScene);
    }, cause => { if (!cancelled) failed(cause instanceof Error ? cause : new Error(String(cause))); });
    return () => { cancelled = true; mounted.current = false; releaseFrame(); };
  }, [url, failed, releaseFrame]);
  useEffect(() => {
    let status: StageStatus = 'loading';
    if (error) status = 'error';
    else if (shown) status = 'ready';
    onStatusChange(status);
    return () => onStatusChange('loading');
  }, [shown, error, onStatusChange]);

  let label = `正在载入${name}…`;
  if (shown) label = `${name}在身边`;
  else if (snapshot) label = `正在画上${name}`;
  else if (progress !== undefined) label = `正在载入${name} · ${Math.floor(progress * 100)}%`;

  return <>
    <div className="easel-character" data-visible={shown && !error ? '' : undefined}
      data-lighting={eco ? 'minimal_eco' : lighting}
      aria-hidden={!shown || !!error} aria-label={`${name}的 3D 舞台`}>
      {Scene && !error ? <StageBoundary onError={failed}>
        <Scene url={assetUrl(url)!} timeline={timeline} themeId={assets.theme_id} characterName={name} framing={shot} eco={eco} rig={assets.rig} {...signals} onTouch={touch}
          motionManifestUrl={assets.motion_manifest_url ? assetUrl(assets.motion_manifest_url) : null} active={!suspended && (!snapshot || shown)}
          onReady={ready} onError={failed} onProgress={reportProgress} />
      </StageBoundary> : null}
    </div>
    {snapshot && !error ? <StageBrush key={String(reduced)} source={snapshot} reduced={reduced} suspended={suspended}
      onReveal={() => setShown(true)} onEnd={() => { setShown(true); setSnapshot(undefined); releaseFrame(); }}
      onError={failed} /> : null}
    <div className="easel-label easel-stage-picker easel-stage-caption" role="group" aria-label="选择画架舞台"
      data-error={error ? '' : undefined}
      data-loading={!snapshot && !shown && !error ? '' : undefined}>
      <div className="easel-stage-view">
        {shown && <button type="button" aria-label={'切换为' + labels[next[framing]]} onClick={() => setFraming(next[framing])}>
          <Scan size={15} strokeWidth={1.5} />{labels[framing]}
        </button>}
        {shown && <button type="button" aria-label="省电光线" aria-pressed={eco} onClick={() => setEco(value => !value)}>
          {eco ? '省电光线' : lighting === 'shence_lamplight' ? '神策府灯下' : lighting === 'cloud_court_noon' ? '云庭午后' : '时间线光线'}
        </button>}
        {touchError && <span role="alert">触摸未送达：{touchError}</span>}
        {error ? <>
          <span role="status" title={error.message}>舞台没能打开：{error.message}</span>
          <button type="button" aria-label="重试 3D 舞台" title="重试" onClick={retry}><RotateCw size={15} /></button>
          <button type="button" onClick={onOpenSettings}>去设置</button>
        </> : <span role="status">{label}
          {!snapshot && !shown ? <progress aria-label="3D 模型载入进度" max={1} value={progress} /> : null}
        </span>}
      </div>
      <div className="easel-stage-actions">{actions}</div>
    </div>
  </>;
}
