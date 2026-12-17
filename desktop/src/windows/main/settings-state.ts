import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { useEffect, useRef, useState } from 'react';
import { errorText, request } from '../../shared/protocol';
import type { DesktopPreferences, PreferencePatch, TimelineId, VoiceEnrollmentSource } from '../../shared/protocol';

export const TIMELINE_TITLES = { pre34: '哀丽秘榭', v36_khaslana: '重逢的黎明' } as const;
export type StudioRole = { id: string; timeline: TimelineId };
export type DesktopState = ReturnType<typeof useDesktopPreferences>;

type VoiceEnrollment = { role: StudioRole } & (
  { phase: 'choosing' | 'submitting' } | { phase: 'saved'; boundBoth: boolean } | { phase: 'failed'; error: string }
);

function useVoiceEnrollment(onSaved: (value: DesktopPreferences) => void) {
  const pending = useRef(false);
  const [state, setState] = useState<VoiceEnrollment>();
  async function enroll(role: StudioRole, kind: VoiceEnrollmentSource['source'], applyBoth: boolean) {
    if (pending.current) return;
    pending.current = true;
    try {
      let source: VoiceEnrollmentSource = { source: 'bundled_character' };
      if (kind === 'file') {
        setState({ role, phase: 'choosing' });
        const path = await open({ title: '选择用于复刻的 WAV 音频', multiple: false,
          filters: [{ name: 'WAV 音频', extensions: ['wav'] }] });
        if (path === null) { setState(undefined); return; }
        source = { source: 'file', path };
      }
      setState({ role, phase: 'submitting' });
      const { preferences } = await request('settings.voice.enroll', {
        character_id: role.id, timeline_id: role.timeline, ...source, apply_both_timelines: applyBoth,
      });
      onSaved(preferences);
      const boundBoth = applyBoth && preferences.voices_set.includes(role.id + ':pre34')
        && preferences.voices_set.includes(role.id + ':v36_khaslana');
      setState({ role, phase: 'saved', boundBoth });
    } catch (cause) {
      setState({ role, phase: 'failed', error: errorText(cause) });
    } finally { pending.current = false; }
  }
  return { state, enroll, clear: () => setState(undefined), busy: state?.phase === 'choosing' || state?.phase === 'submitting' };
}

export interface GalleryContents { directory: string; images: string[]; failures: [string, string][] }
export const inspectGallery = () => invoke<GalleryContents>('inspect_gallery');
const configureGallery = (directory: string, validateOnly = false) =>
  invoke<void>('configure_gallery', { directory, validateOnly });

export function useDesktopPreferences(connected: boolean) {
  const [settings, setSettings] = useState<DesktopPreferences>();
  const voiceEnrollment = useVoiceEnrollment(setSettings);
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
  return { settings, galleryKey, error, retry: () => setRetry(n => n + 1), setSettings, save, voiceEnrollment };
}
