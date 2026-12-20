import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { StageAssets } from '../protocol';
import './skins/jingyuan.css';
import './skins/firefly.css';

const system = matchMedia('(prefers-color-scheme: dark)');
export function applyTheme(assets: StageAssets | undefined, dark: boolean) {
  const card = assets && !assets.pack.builtin && assets.theme;
  const theme = assets?.pack.theme;
  const colors = card ? { '--custom-accent': card.accent, '--custom-gold': card.accent_2,
    '--custom-shade': card.shade } : theme?.tokens[dark ? 'dark' : 'light'];
  return { skin: card ? 'custom' : theme?.skin, colors: colors as CSSProperties | undefined };
}

export function usePaperMode(characterId?: string, initial?: 'light' | 'dark') {
  const key = 'paper-light.' + characterId;
  const [preferences, select] = useState<Record<string, string>>({});
  const [systemDark, setSystemDark] = useState(system.matches);
  useEffect(() => {
    const change = () => setSystemDark(system.matches);
    system.addEventListener('change', change);
    return () => system.removeEventListener('change', change);
  }, []);
  const mode = preferences[key] ?? localStorage.getItem(key) ?? initial;
  function choose(value: 'light' | 'dark') {
    localStorage.setItem(key, value);
    select(previous => ({ ...previous, [key]: value }));
  }
  return { dark: mode ? mode === 'dark' : systemDark, choose };
}

export function usePackTheme(assets: StageAssets | undefined, galleryDark: boolean) {
  const paper = usePaperMode(assets?.character_id, assets?.pack.theme.tokens.stage?.initial);
  const adjustable = assets?.pack.timelines.length === 1 && !!assets.pack.theme.tokens.dark;
  const dark = adjustable ? paper.dark :
    assets?.pack.builtin ? galleryDark : assets?.theme?.base === 'dark';
  const easelAssets = useMemo(() => {
    const presets = assets?.pack.theme.tokens.stage;
    if (!assets || !presets) return assets;
    return { ...assets, theme_id: presets[dark ? 'dark' : 'light'].id };
  }, [assets, dark]);
  return { ...applyTheme(assets, dark), dark, adjustable, choose: paper.choose, easelAssets };
}
