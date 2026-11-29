import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { errorText, type StageAssets, type TimelineId } from '../../../shared/protocol';

type Location = 'easel' | 'opening' | 'desktop' | 'returning';

export interface PartnerContext {
  assets: StageAssets | null;
  timeline: TimelineId;
  paused: boolean;
  pauseToken?: string;
  powerSaver?: boolean;
  session?: string;
}

export function useStagePartner(assets: StageAssets | undefined, timeline: TimelineId, paused: boolean, session?: string, powerSaver = false) {
  const [location, setLocation] = useState<Location>('easel');
  const [error, setError] = useState('');
  const [acknowledged, setAcknowledged] = useState<string>();
  const pauseToken = useMemo(() => paused && location === 'desktop' ? crypto.randomUUID() : undefined, [paused, location]);
  const canRenderWorkshop = location === 'easel' || (!!pauseToken && acknowledged === pauseToken);
  const subscriptions = useRef<Promise<(() => void)[]> | undefined>(undefined);
  const latest = useRef<PartnerContext>({ assets: assets ?? null, timeline, paused, session, powerSaver });
  useLayoutEffect(() => {
    latest.current = { assets: assets ?? null, timeline, paused, session, powerSaver, pauseToken };
  }, [assets, timeline, paused, session, powerSaver, pauseToken]);
  useEffect(() => {
    const listeners = [listen('stage-partner-closed', () => setLocation('easel'), { target: 'main' }),
      listen<string>('stage-partner-paused', ({ payload }) => {
        if (payload === latest.current.pauseToken) setAcknowledged(payload);
      }, { target: 'main' })];
    subscriptions.current = Promise.all(listeners);
    void subscriptions.current.catch(cause => setError(errorText(cause)));
    return () => { for (const listener of listeners) void listener.then(unlisten => unlisten(), console.error); };
  }, []);
  useEffect(() => {
    if (location !== 'desktop') return;
    void invoke('stage_partner_update', { context: latest.current })
      .catch(cause => setError(errorText(cause)));
  }, [location, assets, timeline, paused, session, powerSaver, pauseToken]);
  useEffect(() => {
    if (!pauseToken || canRenderWorkshop) return;
    const timeout = window.setTimeout(() => setError('未收到桌面伙伴停止绘制的回执。'), 6000);
    return () => window.clearTimeout(timeout);
  }, [pauseToken, canRenderWorkshop]);

  async function open() {
    if (!assets?.pmx_url || location !== 'easel') return;
    setError('');
    flushSync(() => setLocation('opening'));
    try {
      const { awaitStageReleased } = await import('../scene/StageScene');
      await Promise.all([awaitStageReleased(), subscriptions.current]);
      await invoke('stage_partner_open', { context: latest.current });
      setLocation(current => current === 'opening' ? 'desktop' : current);
    } catch (cause) {
      setError(errorText(cause));
      setLocation('easel');
    }
  }
  async function recall() {
    if (location !== 'desktop') return;
    setLocation('returning');
    try {
      await invoke('stage_partner_close');
    } catch (cause) {
      setError(errorText(cause));
      setLocation('desktop');
    }
  }
  return { canRenderWorkshop, away: location !== 'easel', busy: location === 'opening' || location === 'returning', error, open, recall };
}
