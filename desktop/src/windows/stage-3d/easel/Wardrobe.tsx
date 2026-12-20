import { useEffect, useState } from 'react';
import { Shirt } from 'lucide-react';
import { errorText, request } from '../../../shared/protocol';
import type { StageAssets } from '../../../shared/protocol';
import { assetUrl } from '../../main/avatar-paint';
import type { PreviewJob, PreviewReply } from './outfit-preview.worker';

const OUTFIT_NAMES: Record<string, string> = { pre34: '白厄 · 常服', v36_khaslana: '卡厄斯兰那' };
const previews = new Map<string, PreviewReply>();

interface Props {
  assets: StageAssets;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange: () => void;
}

export function Wardrobe({ assets, open, onOpen, onChange }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [, repaint] = useState(0);
  const timeline = assets.timeline_id ?? 'pre34';
  useEffect(() => {
    if (!open) return;
    const pending = assets.outfits.flatMap<PreviewJob>(outfit => {
      const url = assetUrl(outfit.pmx_url);
      return url && !previews.has(timeline + ':' + url)
        ? [{ url, timeline, aliases: outfit.rig?.bone_aliases, armSpread: outfit.rig?.arm_spread }] : [];
    });
    if (!pending.length) return;
    const worker = new Worker(new URL('./outfit-preview.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<PreviewReply>) => {
      const key = timeline + ':' + data.url;
      if (previews.size >= 24) previews.delete(previews.keys().next().value!);
      previews.set(key, data);
      repaint(n => n + 1);
    };
    worker.onerror = event => setError(event.message || '服装小样进程异常');
    worker.postMessage(pending);
    return () => worker.terminate();
  }, [open, timeline, assets.outfits]);
  async function select(outfit_id: string) {
    setBusy(true);
    setError('');
    try {
      await request('library.outfits.select', {
        character_id: assets.character_id, timeline_id: assets.timeline_id, outfit_id,
      });
      onChange();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return <div className="easel-label stage-wardrobe" data-open={open || undefined}
    onKeyDown={event => { if (event.key === 'Escape') onOpen(false); }}>
    <button type="button" aria-label="服装抽屉" aria-expanded={open} onClick={() => onOpen(!open)}>
      <Shirt size={17} strokeWidth={1.5} /> 服装
    </button>
    {open && <section aria-label="角色服装" className="stage-outfits">
      <strong>角色服装</strong>
      {assets.outfits.map(outfit => {
        const name = OUTFIT_NAMES[outfit.outfit_id] ?? outfit.name;
        const preview = previews.get(timeline + ':' + assetUrl(outfit.pmx_url));
        return <button key={outfit.outfit_id} type="button" disabled={busy}
          aria-pressed={outfit.outfit_id === assets.outfit_id} onClick={() => void select(outfit.outfit_id)}>
          {preview && 'image' in preview ? <img src={preview.image} alt="" />
            : <span className="stage-outfit-placeholder" title={preview?.error}>{preview ? '小样未载入' : '正在画小样'}</span>}
          {name}
        </button>;
      })}
      {error && <span role="alert">换装失败：{error}</span>}
    </section>}
  </div>;
}
