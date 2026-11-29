import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { errorText, type StageAssets, type TimelineId } from '../../../shared/protocol';

type Location = 'easel' | 'opening' | 'desktop' | 'returning';

export interface PartnerContext {
  assets: StageAssets | null;
  timeline: TimelineId;
  paused: boolean;
  session?: string;
}

export function useStagePartner(assets: StageAssets | undefined, timeline: TimelineId, paused: boolean, session?: string) {
  const [location, setLocation] = useState<Location>('easel');
  const [error, setError] = useState('');
  const closed = useRef<Promise<() => void> | undefined>(undefined);
  const latest = useRef<PartnerContext>({ assets: assets ?? null, timeline, paused, session });
  useLayoutEffect(() => { latest.current = { assets: assets ?? null, timeline, paused, session }; }, [assets, timeline, paused, session]);
  useEffect(() => {
    const subscription = listen('stage-partner-closed', () => setLocation('easel'), { target: 'main' });
    closed.current = subscription;
    return () => { void subscription.then(unlisten => unlisten()); };
  }, []);
  useEffect(() => {
    if (location !== 'desktop') return;
    void invoke('stage_partner_update', { context: latest.current })
      .catch(cause => setError(errorText(cause)));
  }, [location, assets, timeline, paused, session]);

  async function open() {
    if (!assets?.pmx_url || location !== 'easel') return;
    setError('');
    flushSync(() => setLocation('opening'));
    try {
      const { awaitStageReleased } = await import('../scene/StageScene');
      await Promise.all([awaitStageReleased(), closed.current]);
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
  return { away: location !== 'easel', busy: location === 'opening' || location === 'returning', error, open, recall };
}
