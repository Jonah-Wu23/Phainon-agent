import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { StageAssets } from '../protocol';
import './skins/jingyuan.css';

const system = matchMedia('(prefers-color-scheme: dark)');
export function applyTheme(assets: StageAssets | undefined, dark: boolean) {
  const card = assets && !assets.pack.builtin && assets.theme;
  const theme = assets?.pack.theme;
  const colors = card ? { '--custom-accent': card.accent, '--custom-gold': card.accent_2,
    '--custom-shade': card.shade } : theme?.tokens[dark ? 'dark' : 'light'];
  return { skin: card ? 'custom' : theme?.skin, colors: colors as CSSProperties | undefined };
}

export function usePackTheme(assets: StageAssets | undefined, galleryDark: boolean) {
  const key = 'paper-light.' + assets?.character_id;
  const [preferences, select] = useState<Record<string, string>>({});
  const [systemDark, setSystemDark] = useState(system.matches);
  useEffect(() => {
    const change = () => setSystemDark(system.matches);
    system.addEventListener('change', change);
    return () => system.removeEventListener('change', change);
  }, []);
  const mode = preferences[key] ?? localStorage.getItem(key);
  const adjustable = assets?.pack.timelines.length === 1 && !!assets.pack.theme.tokens.dark;
  const dark = adjustable ? (mode ? mode === 'dark' : systemDark) :
    assets?.pack.builtin ? galleryDark : assets?.theme?.base === 'dark';
  function choose(value: string) {
    localStorage.setItem(key, value);
    select(previous => ({ ...previous, [key]: value }));
  }
  const easelAssets = useMemo(() => {
    const presets = assets?.pack.theme.tokens.stage;
    if (!assets || !presets) return assets;
    return { ...assets, theme_id: presets[dark ? 'dark' : 'light'].id };
  }, [assets, dark]);
  return { ...applyTheme(assets, dark), dark, adjustable, choose, easelAssets };
}
