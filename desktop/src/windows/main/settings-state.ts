import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { errorText, request } from '../../shared/protocol';
import type { DesktopPreferences, PreferencePatch } from '../../shared/protocol';

export const TIMELINE_TITLES = { pre34: '正午麦田', v36_khaslana: '重逢的黎明' } as const;

export interface GalleryContents { directory: string; images: string[]; failures: [string, string][] }
export const inspectGallery = () => invoke<GalleryContents>('inspect_gallery');
const configureGallery = (directory: string, validateOnly = false) =>
  invoke<void>('configure_gallery', { directory, validateOnly });

export function useDesktopPreferences(connected: boolean) {
  const [settings, setSettings] = useState<DesktopPreferences>();
  const [galleryKey, setGalleryKey] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!connected) return;
    let active = true;
    void request('settings.desktop.get', {}).then(async result => {
      if (!active) return;
      setSettings(result);
      try {
        await configureGallery(result.gallery_dir);
        if (active) { setGalleryKey(result.gallery_dir); setError(''); }
      } catch (cause) { if (active) setError(errorText(cause)); }
    }, cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [connected, retry]);

  async function save(patch: PreferencePatch) {
    if (patch.gallery_dir !== undefined) await configureGallery(patch.gallery_dir, true);
    const result = await request('settings.desktop.save', patch);
    setSettings(result);
    if (patch.gallery_dir !== undefined) {
      await configureGallery(result.gallery_dir);
      setGalleryKey(result.gallery_dir);
      setError('');
    }
  }
  return { settings, galleryKey, error, retry: () => setRetry(n => n + 1), setSettings, save };
}
