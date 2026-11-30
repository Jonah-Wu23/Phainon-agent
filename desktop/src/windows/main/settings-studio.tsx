import { open, save } from '@tauri-apps/plugin-dialog';
import { Box, Download, Eye, EyeOff, ImagePlus, Palette, Plus, Shirt, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorText, request } from '../../shared/protocol';
import type { DesktopPreferences, Embodiment, StageAssets, TimelineId } from '../../shared/protocol';
import { assetUrl } from './avatar-paint';
import type { CardSummary } from './library';
import { TIMELINE_TITLES } from './settings-state';
import { AvatarCrop, avatarFileContent } from './settings-avatar-crop';
import type { AvatarCropBox } from './settings-avatar-crop';

const EMOTIONS: Record<Embodiment['emotion'], string> = {
  neutral: '平静', happy: '高兴', gentle: '温柔', focused: '专注', surprised: '惊讶', sad: '难过', worried: '担心',
};
export type StudioRole = { id: string; timeline: TimelineId };

export function VoiceBinding({ role, preferences, onSaved, active }: {
  role: StudioRole; preferences?: DesktopPreferences; onSaved: (value: DesktopPreferences) => void; active: boolean;
}) {
  const [voice, setVoice] = useState('');
  const [showVoice, setShowVoice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const params = { character_id: role.id, timeline_id: role.timeline };
  const bound = preferences?.voices_set.includes(role.id + ':' + role.timeline);
  async function act(action: () => Promise<string>) {
    setBusy(true); setNotice(undefined);
    try { setNotice({ text: await action() }); }
    catch (cause) { setNotice({ text: errorText(cause), error: true }); }
    finally { setBusy(false); }
  }
  function bind(value: string) {
    return act(async () => {
      onSaved(await request('settings.voice.bind', { ...params, voice: value }));
      setVoice(''); setShowVoice(false);
      return value ? '角色音色已保存。' : '已恢复应用默认音色。';
    });
  }
  if (preferences?.voice_provider === 'local') return null;
  return <fieldset className="preferences-fields" disabled={!active || busy || !preferences}>
    <legend>角色音色</legend>
    <p>{bound ? '已绑定专属音色。' : preferences?.default_voice_set ? '使用应用默认音色。' : '尚未绑定音色。'}先在 DashScope 完成音色复刻，再绑定得到的 ID。</p>
    <div className="preferences-voice-id">
      <label>已有音色 ID<input type={showVoice ? 'text' : 'password'} value={voice} autoComplete="new-password"
        placeholder="输入待绑定的音色 ID" onChange={event => setVoice(event.target.value)} /></label>
      <button type="button" className="button quiet" aria-label={showVoice ? '隐藏音色 ID' : '显示音色 ID'}
        title={showVoice ? '隐藏音色 ID' : '显示音色 ID'} onClick={() => setShowVoice(value => !value)}>
        {showVoice ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
      </button>
    </div>
    <div className="preferences-actions">
      <button className="button primary" disabled={!voice.trim()} onClick={() => void bind(voice)}>绑定音色</button>
      {bound ? <button className="button quiet" onClick={() => void bind('')}>恢复默认音色</button> : null}
      <button className="button quiet" disabled={!preferences?.voice_available || !preferences.voice_key_set || (!bound && !preferences.default_voice_set)} onClick={() => void act(async () => {
        await request('settings.voice.preview', params); return '试听已播放。';
      })}>{busy ? '正在处理…' : '试听已保存的音色'}</button>
    </div>
    {notice ? <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null}
  </fieldset>;
}

export function StudioPage({ current, preferences, onSaved, connected, canStart, onStart, onTimeline, onAssets }: {
  current: StudioRole; preferences?: DesktopPreferences; onSaved: (value: DesktopPreferences) => void;
  connected: boolean; canStart: boolean; onStart: (card: CardSummary) => void;
  onTimeline: (timeline: Exclude<TimelineId, 'default'>) => void; onAssets: () => void;
}) {
  const [cards, setCards] = useState<CardSummary[]>();
  const [role, setRole] = useState(current);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!connected) return;
    let active = true;
    void request('library.cards.list', {}).then(items => { if (active) setCards(items); }, cause => {
      if (active) setNotice({ text: errorText(cause), error: true });
    });
    return () => { active = false; };
  }, [connected, revision]);
  async function act(action: () => Promise<void>) {
    setBusy(true); setNotice(undefined);
    try { await action(); }
    catch (cause) { setNotice({ text: errorText(cause), error: true }); }
    finally { setBusy(false); }
  }
  function importCard() {
    return act(async () => {
      const path = await open({ title: '导入角色卡', multiple: false,
        filters: [{ name: 'SillyTavern 角色卡', extensions: ['json', 'png'] }] });
      if (!path) return;
      const card = await request('library.cards.import', { path });
      setRevision(n => n + 1);
      setRole({ id: card.card_id, timeline: 'default' });
      const needsCorrection = 'theme_warning' in card;
      setNotice({ text: '已导入角色卡：' + card.name + (needsCorrection ? '。原卡配色未应用，请在画室修正后保存。' : ''),
        error: needsCorrection });
    });
  }
  function exportCard(card: CardSummary, format: 'png' | 'json') {
    return act(async () => {
      const path = await save({ title: '导出角色卡', defaultPath: '角色卡.' + format,
        filters: [{ name: format.toUpperCase(), extensions: [format] }] });
      if (!path) return;
      if (!path.toLowerCase().endsWith('.' + format)) throw new Error('请选择 .' + format + ' 文件。');
      await request('library.cards.export', { card_id: card.card_id, path });
      setNotice({ text: '已导出角色卡：' + card.name });
    });
  }
  const selected = cards?.find(card => card.card_id === role.id);
  return <>
    <div className="preferences-studio">
      <article className="preferences-feature">
        <Palette size={23} aria-hidden="true" /><div><span className="preferences-eyebrow">内置角色</span><h3>白厄</h3><p>为两段时间线分别选择服装和音色。</p></div>
        <div className="preferences-actions">{Object.entries(TIMELINE_TITLES).map(([timeline, name]) => <button key={timeline}
          className="button quiet" aria-pressed={role.id === 'phainon' && role.timeline === timeline}
          onClick={() => setRole({ id: 'phainon', timeline: timeline as StudioRole['timeline'] })}>{name}</button>)}</div>
      </article>
      <div className="preferences-row-heading"><h3>导入角色</h3><button className="button quiet" disabled={!connected || busy} onClick={() => void importCard()}><Plus size={15} />导入角色卡</button></div>
      <p>支持 SillyTavern V2 / V3 的 PNG 和 JSON。编程执行仍由神秘的古代机械负责。</p>
      {!connected ? <p role="status">连接 Sidecar 后读取本地角色。</p> : !cards && !notice ? <p role="status">正在读取角色…</p> : null}
      {cards?.length === 0 ? <p>还没有导入角色。</p> : null}
      {cards?.length ? <ul className="preferences-cards">{cards.map(card => <li key={card.card_id}>
        <button className="button quiet" aria-pressed={role.id === card.card_id} onClick={() => setRole({ id: card.card_id, timeline: 'default' })}>
          <strong>{card.name}</strong><small>{card.spec === 'chara_card_v3' ? 'V3' : 'V2'} · {card.has_png ? 'PNG' : 'JSON'}</small>
        </button>
      </li>)}</ul> : null}
      {notice ? <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null}
    </div>
    <section className="preferences-editor">
      <header className="preferences-row-heading"><h3>{role.id === 'phainon' && role.timeline !== 'default' ? '白厄 · ' + TIMELINE_TITLES[role.timeline] : selected?.name ?? '角色素材'}</h3>
        {role.id === 'phainon' && role.timeline !== 'default' && role.timeline !== current.timeline ?
          <button className="button quiet" disabled={!canStart} onClick={() => onTimeline(role.timeline as Exclude<TimelineId, 'default'>)}>前往这段时间线</button> : null}
      </header>
      {selected ? <div className="preferences-actions">
        <button className="button primary" disabled={!canStart || busy} onClick={() => onStart(selected)}>开始会话</button>
        <button className="button quiet" disabled={busy} onClick={() => void exportCard(selected, 'json')}><Download size={14} />导出 JSON</button>
        {selected.has_png ? <button className="button quiet" disabled={busy} onClick={() => void exportCard(selected, 'png')}><Download size={14} />导出 PNG</button> : null}
      </div> : null}
      <RoleAssets key={role.id + ':' + role.timeline} role={role} active={connected} onAssets={onAssets} />
      <VoiceBinding key={'voice:' + role.id + ':' + role.timeline} role={role} preferences={preferences} onSaved={onSaved} active={connected} />
    </section>
  </>;
}

type AssetNotice = { text: string; error?: boolean; theme?: boolean };
type StudioAssets = StageAssets & { theme_warning?: string };

function RoleThemeEditor({ theme, disabled, notice, onSave }: {
  theme: StageAssets['theme']; disabled: boolean; notice?: AssetNotice; onSave: (theme: StageAssets['theme']) => void;
}) {
  const [base, setBase] = useState(theme?.base ?? 'light');
  const [colors, setColors] = useState({ accent: theme?.accent ?? '', accent_2: theme?.accent_2 ?? '', shade: theme?.shade ?? '' });
  const fields = [['accent', '主色'], ['accent_2', '点缀色'], ['shade', '阴影色']] as const;
  return <fieldset className="preferences-fields" disabled={disabled}>
    <legend><Palette size={15} />角色配色</legend>
    <label>信纸底色<select value={base} onChange={event => setBase(event.target.value)}>
      <option value="light">浅色</option><option value="dark">深色</option>
    </select></label>
    {fields.map(([key, title]) => <label key={key}>{title}<input value={colors[key]} maxLength={7} placeholder="#RRGGBB"
      onChange={event => setColors(previous => ({ ...previous, [key]: event.target.value }))} /></label>)}
    <p>留空沿用信纸配色。保存前检查正文和按钮文字，对比度须达到 4.5:1。</p>
    <div className="preferences-actions">
      <button className="button primary" onClick={() => onSave({ base, ...Object.fromEntries(Object.entries(colors).filter(([, color]) => color)) })}>保存角色配色</button>
      <button className="button quiet" onClick={() => onSave(null)}>恢复角色卡配色</button>
    </div>
    {notice ? <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null}
  </fieldset>;
}

function RoleAssets({ role, active, onAssets }: { role: StudioRole; active: boolean; onAssets: () => void }) {
  const [assets, setAssets] = useState<StudioAssets>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<AssetNotice>();
  const [emotion, setEmotion] = useState<Embodiment['emotion']>('neutral');
  const [avatarRevision, setAvatarRevision] = useState(0);
  useEffect(() => {
    if (!active) return;
    let current = true;
    void request('library.stage.assets', { character_id: role.id, timeline_id: role.timeline }).then(value => {
      if (current) setAssets(value);
    }, cause => { if (current) setNotice({ text: errorText(cause), error: true }); });
    return () => { current = false; };
  }, [active, role.id, role.timeline]);
  const params = { character_id: role.id, timeline_id: role.timeline };
  async function act(action: () => Promise<StageAssets | undefined>, theme = false) {
    setBusy(true); setNotice(undefined);
    try {
      const result = await action();
      if (!result) return false;
      setAssets(result); onAssets(); setNotice({ text: '角色素材已保存。', theme });
      return true;
    } catch (cause) { setNotice({ text: errorText(cause), error: true, theme }); return false; }
    finally { setBusy(false); }
  }
  function outfit(directory: boolean) {
    return act(async () => {
      const path = await open({ directory, multiple: false, title: '导入 3D 服装',
        ...(directory ? {} : { filters: [{ name: 'MMD 服装', extensions: ['zip', 'pmx'] }] }) });
      if (!path) return;
      const outfit_id = await request('library.outfits.import', { character_id: role.id, path });
      return request('library.outfits.select', { ...params, outfit_id });
    });
  }
  function bindPack(method: 'library.pixel.bind' | 'library.pet.bind') {
    return act(async () => {
      const path = await open({ directory: true, multiple: false, title: method === 'library.pet.bind' ? '选择宠物包' : '选择像素形象包' });
      if (!path) return;
      await request(method, { character_id: role.id, path });
      return request('library.stage.assets', params);
    });
  }
  async function bindAvatar(file: File, crop: AvatarCropBox) {
    const saved = await act(async () => {
      await request('library.avatar.bind', { character_id: role.id, emotion, image: await avatarFileContent(file), crop });
      return request('library.stage.assets', params);
    });
    if (saved) setAvatarRevision(value => value + 1);
    return saved;
  }
  const avatar = assets?.avatar.emotions[emotion];
  const staticAvatar = assets?.avatar.static_url;
  const outfitPreview = assets?.outfits.find(item => item.outfit_id === assets.outfit_id)?.preview_url;
  const themeNotice = notice?.theme ? notice : assets?.theme_warning ? { text: assets.theme_warning, error: true } : undefined;
  return <>
    {role.id !== 'phainon' && assets ? <RoleThemeEditor key={JSON.stringify(assets.theme)} theme={assets.theme}
      disabled={busy || !active} notice={themeNotice}
      onSave={theme => void act(() => request('library.theme.set', { character_id: role.id, theme }), true)} /> : null}
    <fieldset className="preferences-fields" disabled={busy || !active}>
      <legend><Shirt size={15} />3D 外观</legend>
      <label>默认服装<select value={assets?.outfit_id ?? ''} disabled={!assets?.outfits.length} onChange={event => {
        const outfit_id = event.target.value;
        if (outfit_id) void act(() => request('library.outfits.select', { ...params, outfit_id }));
      }}><option value="" disabled>尚无服装</option>{assets?.outfits.map(item => <option key={item.outfit_id}>{item.outfit_id}</option>)}</select></label>
      {outfitPreview ? <img className="preferences-outfit" alt="默认服装缩略图" src={assetUrl(outfitPreview)} /> : null}
      <div className="preferences-actions"><button className="button quiet" onClick={() => void outfit(true)}><Upload size={14} />导入 PMX 目录</button>
        <button className="button quiet" onClick={() => void outfit(false)}>导入模型或 ZIP</button></div>
      <p>导入时校验贴图并生成骨骼说明；运行 3D 舞台需 Phase 3 支持。</p>
    </fieldset>
    <fieldset className="preferences-fields" disabled={busy || !active}>
      <legend><Box size={15} />像素形象</legend><p>像素包：{assets?.pixel ? '可用' : '尚未配置'} · 宠物包：{assets?.composer_pet ? '可用' : '尚未配置'}</p>
      <div className="preferences-actions"><button className="button quiet" onClick={() => void bindPack('library.pixel.bind')}>导入像素包</button><button className="button quiet" onClick={() => void bindPack('library.pet.bind')}>导入宠物包</button></div>
    </fieldset>
    <fieldset className="preferences-fields" disabled={busy || !active}>
      <legend><ImagePlus size={15} />情绪头像</legend>
      <label>情绪<select value={emotion} onChange={event => setEmotion(event.target.value as Embodiment['emotion'])}>{Object.entries(EMOTIONS).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</select></label>
      <AvatarCrop key={emotion} onSave={bindAvatar} onDraft={() => setNotice(undefined)} disabled={busy || !active} />
      {avatar || staticAvatar ? <div className="preferences-previews">{([96, 44] as const).map(size => <figure key={size + ':' + avatarRevision}>
        <img src={assetUrl(avatar?.[size === 96 ? 'preview_96_url' : 'preview_44_url'] ?? avatar?.url ?? staticAvatar!)} width={size} height={size} alt={EMOTIONS[emotion] + '头像'} /><figcaption>{size}px</figcaption>
      </figure>)}</div> : <p>还没有自定义头像。</p>}
    </fieldset>
    {notice && !notice.theme ? <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null}
  </>;
}
