import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ArrowDownToLine, GripHorizontal, Pin, Scaling } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { errorText, request } from '../../../shared/protocol';
import type { StageAssets, StageTouchInput } from '../../../shared/protocol';
import { assetUrl } from '../../main/avatar-paint';
import type { PartnerContext } from '../easel/useStagePartner';
import { useStageSignals } from '../easel/useStageSignals';
import { awaitStageReleased, StageScene } from '../scene/StageScene';
import './partner.css';

type StageContext = PartnerContext & { assets: StageAssets; url: string; motionManifestUrl: string | null };
type StageLoad = { context: StageContext } | { error: string; pauseToken?: string };

function acknowledgePause(token: string) {
  void emitTo('main', 'stage-partner-paused', token).catch(cause => console.error('伙伴窗无法确认停帧', cause));
}

function useAcknowledgeAfterRelease(token?: string) {
  useEffect(() => {
    if (!token) return;
    void awaitStageReleased().then(() => acknowledgePause(token), cause => console.error('伙伴窗释放舞台失败', cause));
  }, [token]);
}

function resolveStage(context: PartnerContext, previous?: StageLoad): StageLoad {
  const { assets } = context;
  if (!assets) return { error: '当前会话的 3D 素材不可用。', pauseToken: context.pauseToken };
  const { pmx_url, motion_manifest_url } = assets;
  if (!pmx_url) return { error: '还没有设置 3D 模型。', pauseToken: context.pauseToken };
  const url = assetUrl(pmx_url);
  const motionManifestUrl = motion_manifest_url ? assetUrl(motion_manifest_url) : null;
  if (!url || motionManifestUrl === undefined) return { error: '3D 舞台素材地址不在授权范围内。', pauseToken: context.pauseToken };
  const previousRig = previous && 'context' in previous ? previous.context.assets.rig : undefined;
  // 工坊暂停只切换活动状态。IPC 会重新反序列化素材，保持相同骨骼配置的引用可保留当前画布。
  const rig = JSON.stringify(previousRig) === JSON.stringify(assets.rig) ? previousRig ?? null : assets.rig;
  return { context: { ...context, assets: { ...assets, rig }, url, motionManifestUrl } };
}

function usePartnerStage() {
  const [stage, setStage] = useState<StageLoad>();
  useEffect(() => {
    let disposed = false;
    let updated = false;
    let stop: (() => void) | undefined;

    async function subscribe() {
      const unlisten = await getCurrentWindow().listen<PartnerContext>('stage-partner-context', ({ payload }) => {
        if (disposed) return;
        updated = true;
        setStage(previous => resolveStage(payload, previous));
      });
      if (disposed) { unlisten(); return; }
      stop = unlisten;
      const context = await invoke<PartnerContext>('stage_partner_context');
      if (!disposed && !updated) setStage(resolveStage(context));
    }

    void subscribe().catch(cause => {
      console.error('桌面伙伴载入失败', cause);
      if (!disposed && !updated) setStage({ error: errorText(cause) });
    });
    return () => { disposed = true; stop?.(); };
  }, []);
  return stage;
}

function PartnerStage({ assets, session, timeline, paused, fpsLimit, pauseToken, powerSaver, url, motionManifestUrl }: StageContext) {
  const signals = useStageSignals(session);
  const [ready, setReady] = useState(false);
  const [renderError, setRenderError] = useState<string>();
  useAcknowledgeAfterRelease(powerSaver || renderError !== undefined ? pauseToken : undefined);
  const [touchError, setTouchError] = useState<string>();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function touch(fact: StageTouchInput) {
    if (!mounted.current || !session || paused) return;
    setTouchError(undefined);
    void request('interaction.3d.touch', { ...fact, conversation_id: session, character_id: assets.character_id })
      .catch(cause => {
        console.error('桌面伙伴触摸未送达', cause);
        if (mounted.current) setTouchError(errorText(cause));
      });
  }

  return <>
    {!powerSaver && renderError === undefined ? <StageScene
      {...signals} url={url} timeline={timeline} themeId={assets.theme_id}
      characterName={assets.pack.name}
      rig={assets.rig} motionManifestUrl={motionManifestUrl}
      framing="full" transparent={true} active={!paused} fpsLimit={fpsLimit} onTouch={touch} pauseToken={pauseToken} onPaused={acknowledgePause}
      onReady={snapshot => { snapshot.close(); setReady(true); }}
      onError={cause => { console.error('桌面伙伴渲染失败', cause); setRenderError(errorText(cause)); }}
      onProgress={() => setReady(false)}
    /> : null}
    {renderError !== undefined ? <p className="partner-status" role="alert">3D 舞台载入失败：{renderError}</p>
      : powerSaver ? <p className="partner-status" role="status">省电模式已暂停桌面伙伴。</p>
       : paused ? <p className="partner-status" role="status">画架正在显示工坊，桌面伙伴已暂停。</p>
      : touchError ? <p className="partner-status" role="alert">触摸未送达：{touchError}</p>
      : !ready ? <p className="partner-status" role="status">正在载入 3D 舞台…</p> : null}
  </>;
}

function PartnerWindow() {
  const stage = usePartnerStage();
  useAcknowledgeAfterRelease(stage && 'error' in stage ? stage.pauseToken : undefined);
  const [pinned, setPinned] = useState(false);
  const [pending, setPending] = useState(false);
  const [windowError, setWindowError] = useState<string>();

  function reportWindowError(cause: unknown) {
    console.error('桌面伙伴窗口操作失败', cause);
    setWindowError(errorText(cause));
  }

  async function control(action: 'pin' | 'close') {
    setPending(true);
    setWindowError(undefined);
    try {
      if (action === 'close') await invoke('stage_partner_close');
      else {
        await invoke('stage_partner_pin', { pinned: !pinned });
        setPinned(!pinned);
      }
    } catch (cause) {
      reportWindowError(cause);
    } finally {
      setPending(false);
    }
  }

  function startGesture(event: PointerEvent, resize = false) {
    if (!event.isPrimary || event.button !== 0) return;
    setWindowError(undefined);
    const window = getCurrentWindow();
    void (resize ? window.startResizeDragging('SouthEast') : window.startDragging()).catch(reportWindowError);
  }

  return <main className="partner-window" aria-label="桌面伙伴">
    {stage === undefined ? <p className="partner-status" role="status">正在连接桌面伙伴…</p>
      : 'context' in stage ? <PartnerStage {...stage.context}
        key={JSON.stringify([stage.context.session, stage.context.assets.character_id, stage.context.url,
          stage.context.motionManifestUrl, stage.context.assets.rig_url, stage.context.timeline])} />
      : <p className="partner-status" role="alert">桌面伙伴载入失败：{stage.error}</p>}
    <div className="partner-actions">
      <button className="partner-grip--move" type="button" title="拖动窗口" aria-label="拖动窗口"
        onPointerDown={event => startGesture(event)}><GripHorizontal aria-hidden="true" size={14} /></button>
      <button className="partner-grip--resize" type="button" title="调整窗口大小" aria-label="调整窗口大小"
        onPointerDown={event => startGesture(event, true)}><Scaling aria-hidden="true" size={13} /></button>
      <button type="button" title="置顶" aria-label="置顶" aria-pressed={pinned} disabled={pending}
        onClick={() => void control('pin')}><Pin aria-hidden="true" size={16} /></button>
      <button type="button" title="回到窗口里" aria-label="回到窗口里" disabled={pending}
        onClick={() => void control('close')}><ArrowDownToLine aria-hidden="true" size={16} /></button>
    </div>
    {windowError !== undefined ? <p className="partner-window-error" role="alert">窗口操作失败：{windowError}</p> : null}
  </main>;
}

createRoot(document.getElementById('root')!).render(<PartnerWindow />);
