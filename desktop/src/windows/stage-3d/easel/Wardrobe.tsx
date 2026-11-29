import { useState } from 'react';
import { Shirt } from 'lucide-react';
import { errorText, request } from '../../../shared/protocol';
import type { StageAssets } from '../../../shared/protocol';
import { assetUrl } from '../../main/avatar-paint';

interface Props {
  assets: StageAssets;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange: () => void;
}

export function Wardrobe({ assets, open, onOpen, onChange }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
      {assets.outfits.map(outfit => <button key={outfit.outfit_id} type="button" disabled={busy}
        aria-pressed={outfit.outfit_id === assets.outfit_id} onClick={() => void select(outfit.outfit_id)}>
        {outfit.preview_url && <img src={assetUrl(outfit.preview_url) ?? undefined} alt="" />}
        {outfit.outfit_id}
      </button>)}
      {error && <span role="alert">换装失败：{error}</span>}
    </section>}
  </div>;
}
