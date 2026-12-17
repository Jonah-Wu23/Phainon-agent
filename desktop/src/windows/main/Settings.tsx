import { open } from '@tauri-apps/plugin-dialog';
import { ArrowDownToLine, ArrowLeft, Cable, Film, Images, Mic, Palette, ScanLine, Settings2, Smartphone } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { errorText, request } from '../../shared/protocol';
import type { PhainonTimeline, PreferencePatch, TimelineId } from '../../shared/protocol';
import { artworkUrl, decodeArtwork, frameCrop, listPaintings, NARROW_BLEED, NARROW_FADE } from './EaselArtwork';
import type { Frame } from './EaselArtwork';
import { paintEdge } from './EaselEdge';
import { ConnectionSettingsPanel } from './connections';
import type { CardSummary } from './library';
import { inspectGallery } from './settings-state';
import type { DesktopState, StudioRole } from './settings-state';
import type { PartnerLocation } from '../stage-3d/easel/useStagePartner';
import { StudioPage } from './settings-studio';
import { VoiceBinding, VoicePreviewButton, VoiceSecretInput } from './voice-settings';
import { RemoteSettings } from './RemoteSettings';
import { DesktopUpdatePage } from './DesktopUpdate';
import type { DesktopUpdateState } from './DesktopUpdate';
import './settings.css';

const PAGES = {
  studio: { title: '画室', icon: Palette, lead: '为每位角色选择服装和音色，整理表情。' },
  gallery: { title: '素材', icon: Images, lead: '扫描本地官图库，查看图片能否正常读取。' },
  connections: { title: '连接', icon: Cable, lead: '为角色对话选择模型；所有编程执行与订阅对话依赖本机桌面 DSH。' },
  voice: { title: '声音', icon: Mic, lead: '调整听写、朗读与录音按键。' },
  remote: { title: '远程', icon: Smartphone, lead: '在手机上继续这台电脑里的对话。' },
  stage: { title: '舞台', icon: Film, lead: '调整画架用电、信纸光色和界面动效。' },
  update: { title: '软件更新', icon: ArrowDownToLine, lead: '查看当前版本，下载并安装桌面更新。' },
} as const;
export type SettingsPageId = keyof typeof PAGES;

export function SettingsView({ firstPage, timeline, characterId, connected, connectionError, desktop, partnerLocation, close, canStart,
  onCard, onTimeline, onAssets, onConnections, update, drafts }: {
  firstPage: SettingsPageId; timeline: TimelineId; characterId: string; connected: boolean; connectionError?: string;
  desktop: DesktopState; partnerLocation: PartnerLocation; close: () => void; canStart: boolean; onCard: (card: CardSummary) => void;
  onTimeline: (id: PhainonTimeline) => void; onAssets: () => void; onConnections: () => void;
  update: DesktopUpdateState; drafts: Record<string, string>;
}) {
  const [page, setPage] = useState(firstPage);
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [connectionFooter, setConnectionFooter] = useState<HTMLDivElement | null>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { if (content.current) content.current.scrollTop = 0; }, [page]);
  const selected = PAGES[page];
  const role = { id: characterId, timeline };
  return <dialog className="preferences-sheet" ref={dialog} aria-labelledby="preferences-title" onCancel={event => {
    event.preventDefault(); close();
  }} onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
    <SettingsBanner timeline={(timeline !== 'pre34' && timeline !== 'v36_khaslana') || !desktop.settings || desktop.settings.theme === 'timeline'
      ? timeline : desktop.settings.theme} galleryKey={desktop.galleryKey} />
    <header className="preferences-masthead">
      <button type="button" className="preferences-return" onClick={close} autoFocus><ArrowLeft size={16} />回到对话</button>
      <div className="preferences-masthead-title"><Settings2 size={17} aria-hidden="true" /><h1 id="preferences-title">设置</h1></div>
    </header>
    <div className="preferences-scroll" ref={content}>
      <div className="preferences-desk">
        <nav className="preferences-index" aria-label="设置目录">
          <span className="preferences-eyebrow">目录</span>
          {(Object.entries(PAGES) as [SettingsPageId, typeof selected][]).map(([id, item]) => <button type="button" key={id}
            aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}><item.icon size={16} aria-hidden="true" />{item.title}{id === 'update' && update.offer && ' · 新版'}</button>)}
        </nav>
        <section className="preferences-page" aria-labelledby="preferences-page-title">
          <header className="preferences-page-heading"><h2 id="preferences-page-title">{selected.title}</h2><p>{selected.lead}</p></header>
          {page !== 'update' && !connected && connectionError ? <p role="alert" className="preferences-service-error">{connectionError}</p> : null}
          {page !== 'update' && desktop.error ? <p role="alert" className="preferences-service-error">{desktop.error} <button className="button quiet" onClick={desktop.retry}>重试读取设置</button></p> : null}
          <div className="preferences-grid" data-page={page}>
            {page === 'studio' ? <StudioPage current={role} desktop={desktop}
              connected={connected} canStart={canStart} onStart={onCard} onTimeline={onTimeline} onAssets={onAssets} /> : null}
            {page === 'gallery' ? <GalleryPage desktop={desktop} /> : null}
            {page === 'connections' ? connected ? <ConnectionSettingsPanel onSaved={onConnections} footer={connectionFooter} /> : <p>连接 Sidecar 后读取本机设置。</p> : null}
            {page === 'voice' ? <VoicePage desktop={desktop} role={role} connected={connected} /> : null}
            {page === 'remote' ? <RemoteSettings connected={connected} /> : null}
            {page === 'stage' ? <StagePage desktop={desktop} partnerLocation={partnerLocation} /> : null}
            {page === 'update' ? <DesktopUpdatePage update={update} drafts={drafts} close={close} /> : null}
          </div>
        </section>
      </div>
    </div>
    {page === 'connections' && connected ? <div className="preferences-connection-footer" ref={setConnectionFooter} /> : null}
  </dialog>;
}

function SettingsBanner({ timeline, galleryKey }: { timeline: TimelineId; galleryKey: string }) {
  const [frame, setFrame] = useState<Frame>();
  const [error, setError] = useState('');
  const picture = useRef<HTMLDivElement>(null);
  const artImage = useRef<HTMLImageElement>(null);
  const artEdge = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    setFrame(undefined); setError('');
    if (timeline !== 'pre34' && timeline !== 'v36_khaslana') return;
    let active = true;
    void (async () => {
      const select = await listPaintings(!!galleryKey);
      const list = select(timeline, 'strip');
      const art = list[0];
      if (!active || !art) return;
      try {
        const image = await decodeArtwork(art);
        if (active) setFrame({ art, image, timeline, index: 0, count: list.length });
      } catch (cause) {
        if (active) setError('官图未能打开：' + art.file + ' · ' + errorText(cause));
      }
    })().catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [timeline, galleryKey]);
  useLayoutEffect(() => {
    const box = picture.current, image = artImage.current, edge = artEdge.current;
    if (!frame || !box || !image || !edge) return;
    function draw(box: HTMLDivElement, image: HTMLImageElement, edge: HTMLCanvasElement, frame: Frame) {
      const w = box.clientWidth, h = box.clientHeight;
      if (!w || !h) return;
      const crop = frameCrop(frame, w, h, true);
      Object.assign(image.style, { left: crop.x + 'px', top: crop.y + 'px', width: crop.width + 'px', height: crop.height + 'px' });
      paintEdge(edge, frame, crop, w, h, true);
    }
    draw(box, image, edge, frame);
    const observer = new ResizeObserver(() => draw(box, image, edge, frame));
    observer.observe(box);
    return () => observer.disconnect();
  }, [frame]);
  return <div className="preferences-banner" data-timeline={timeline}
    style={{ '--banner-fade': NARROW_FADE + 'px', '--banner-bleed': NARROW_BLEED + 'px' } as React.CSSProperties}>
    <div className="preferences-banner-picture" ref={picture}>
      {frame ? <>
        <div className="preferences-banner-art"><img ref={artImage} src={frame.image.src} crossOrigin="anonymous" alt={frame.art.title} draggable={false} /></div>
        <canvas ref={artEdge} className="preferences-banner-edge" aria-hidden="true" />
      </> : <div className="preferences-banner-empty" aria-hidden="true" />}
    </div>
    {error ? <p className="preferences-art-note" role="status">{error}</p> : frame ? <p className="preferences-art-note">{frame.art.title}</p> : null}
  </div>;
}

function usePreferenceAction(desktop: DesktopState) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  async function act(action: () => Promise<string | undefined>) {
    setBusy(true); setNotice(undefined);
    try { const text = await action(); if (text) setNotice({ text }); }
    catch (cause) { setNotice({ text: errorText(cause), error: true }); }
    finally { setBusy(false); }
  }
  const save = (patch: PreferencePatch) => act(async () => { await desktop.save(patch); return '设置已保存。'; });
  const status = notice ? <p className="preferences-note" role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null;
  return { busy, act, save, status };
}

function GalleryPage({ desktop }: { desktop: DesktopState }) {
  const { act, busy, status } = usePreferenceAction(desktop);
  const [scan, setScan] = useState<{ directory: string; images: string[]; failures: [string, string][] }>();
  const settings = desktop.settings;
  async function scanImages() {
    const result = await inspectGallery();
    const images: string[] = [];
    const failures = [...result.failures];
    for (let index = 0; index < result.images.length; index += 4) {
      await Promise.all(result.images.slice(index, index + 4).map(async file => {
        const image = new Image(); image.src = artworkUrl(file);
        try { await image.decode(); images.push(file); }
        catch (cause) { failures.push([file, errorText(cause)]); }
      }));
    }
    setScan({ directory: result.directory, images: images.sort(), failures: failures.sort((a, b) => a[0].localeCompare(b[0])) });
  }
  return <>
    <fieldset className="preferences-fields" disabled={!settings || busy}>
      <legend>官图素材库</legend>
      <p className="preferences-path">{settings?.gallery_dir || scan?.directory || '使用默认图库。'}</p>
      <div className="preferences-actions">
        <button className="button quiet" onClick={() => void act(async () => {
          const directory = await open({ directory: true, multiple: false, title: '选择本地官图库' });
          if (!directory) return;
          await desktop.save({ gallery_dir: directory, backdrops: {} }); setScan(undefined);
          await scanImages(); return '图库已保存并扫描。';
        })}>选择图库目录</button>
        <button className="button quiet" onClick={() => void act(async () => { await scanImages(); return '扫描已完成。'; })}><ScanLine size={14} />扫描图库</button>
        <button className="button quiet" disabled={!settings?.gallery_dir} onClick={() => void act(async () => {
          await desktop.save({ gallery_dir: '', backdrops: {} }); setScan(undefined); return '已恢复默认图库。';
        })}>恢复默认图库</button>
      </div>
      {busy ? <p role="status">正在处理图库…</p> : null}{status}
      {scan ? <><p>{scan.images.length} 张可用图片 · {scan.failures.length} 个文件无法读取或解码</p>{scan.failures.length ?
        <details><summary>查看读取失败的文件</summary><ul className="preferences-failures">{scan.failures.map(([file, error]) => <li key={file}><strong>{file}</strong><small>{error}</small></li>)}</ul></details> : null}</> : null}
    </fieldset>
  </>;
}

function VoicePage({ desktop, role, connected }: { desktop: DesktopState; role: StudioRole; connected: boolean }) {
  const { busy, act, save, status } = usePreferenceAction(desktop);
  const [draft, setDraft] = useState<PreferencePatch>({});
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const baseUrlHint = useId();
  const settings = desktop.settings;
  const voice = { ...settings, ...draft };
  const local = voice.voice_provider === 'local';
  const newKey = local ? '' : apiKey.trim();
  const dirty = Object.keys(draft).length > 0 || !!newKey;
  const change = (patch: PreferencePatch) => setDraft(previous => ({ ...previous, ...patch }));
  const ready = connected && !busy && !desktop.voiceEnrollment.busy && !!settings;

  function resetKeyInput() {
    setApiKey(''); setShowKey(false);
  }
  async function saveVoice() {
    await desktop.save(newKey ? { ...draft, dashscope_api_key: newKey } : draft);
    setDraft({}); resetKeyInput();
  }
  return <>
    <fieldset className="preferences-fields" disabled={!ready}>
      <legend>识别与合成</legend>
      <label>语音后端<select value={voice.voice_provider ?? 'dashscope'} onChange={event =>
        change({ voice_provider: event.target.value === 'local' ? 'local' : 'dashscope' })}>
        <option value="dashscope">云端 DashScope</option><option value="local">本地离线</option>
      </select></label>
      {local ? <>
        <label>SenseVoice 服务地址<input type="url" value={voice.sensevoice_url ?? ''} onChange={event => change({ sensevoice_url: event.target.value })} /></label>
        <label>GPT-SoVITS 服务地址<input type="url" value={voice.gpt_sovits_url ?? ''} onChange={event => change({ gpt_sovits_url: event.target.value })} /></label>
        <label>参考音频路径<input value={voice.voice_reference_audio ?? ''} onChange={event => change({ voice_reference_audio: event.target.value })} /></label>
        <div className="preferences-actions"><button type="button" className="button quiet" onClick={() => void act(async () => {
          const file = await open({ title: '选择参考音频', multiple: false,
            filters: [{ name: '音频', extensions: ['wav', 'flac', 'mp3', 'ogg'] }] });
          if (typeof file === 'string') change({ voice_reference_audio: file });
          return undefined;
        })}>选择音频</button><p>填写合成服务能读取的路径。</p></div>
        <label>参考提示文本<input value={voice.voice_reference_text ?? ''} onChange={event => change({ voice_reference_text: event.target.value })} /></label>
      </> : <>
        <VoiceSecretInput label="DASHSCOPE_API_KEY" value={apiKey} shown={showKey} onChange={setApiKey}
          placeholder={settings?.dashscope_api_key_set ? '已保存，留空保持不变' : '输入百炼 API Key'}
          onToggle={() => setShowKey(value => !value)} />
        <div className="preferences-actions">
          <p>{settings?.dashscope_api_key_set ? '本机已保存 API Key。' : settings?.voice_key_set ? '当前使用环境变量中的 API Key。' : '本机未配置 API Key。'}</p>
          {settings?.dashscope_api_key_set ? <button type="button" className="button quiet" onClick={() => void act(async () => {
            await desktop.save({ clear_dashscope_api_key: true }); resetKeyInput(); return '已清除保存的 API Key。';
          })}>清除密钥</button> : null}
        </div>
        <label>DASHSCOPE_BASE_URL<input type="url" value={voice.dashscope_base_url ?? ''} aria-describedby={baseUrlHint}
          placeholder="https://llm-xxxxxxxx.cn-beijing.maas.aliyuncs.com/api/v1"
          onChange={event => change({ dashscope_base_url: event.target.value })} /></label>
        <p id={baseUrlHint}>在百炼控制台复制工作空间接口地址，自动识别工作空间与地域</p>
      </>}
      <div className="preferences-actions">
        <button type="button" className="button primary" disabled={!dirty || (local && !voice.voice_reference_audio?.trim())} onClick={() => void act(async () => {
          await saveVoice(); return '语音后端已保存，从下一次录音或朗读生效。';
        })}>保存语音设置</button>
        {!local ? <button type="button" className="button quiet" onClick={() => void act(async () => {
          if (dirty) await saveVoice();
          await request('settings.voice.probe_cloud', {}); return '百炼语音服务可以连接。';
        })}>检测连通</button> : null}
        {local && <><button type="button" className="button quiet" disabled={dirty} onClick={() => void act(async () => {
          await request('settings.voice.probe_local', {}); return '两项本地语音接口均可连接。';
        })}>检测连接</button><VoicePreviewButton params={{ character_id: role.id, timeline_id: role.timeline }}
          label="试听" disabled={dirty} /></>}
      </div>
      {status}
    </fieldset>
    <div className="preferences-voice-column">
      <fieldset className="preferences-fields" disabled={!ready}>
        <legend>录音</legend>
        <label>按住说话快捷键<select value={settings?.ptt_key ?? 'off'} onChange={event => void save({ ptt_key: event.target.value as NonNullable<typeof settings>['ptt_key'] })}>
          <option value="off">关闭全窗快捷键</option><option>F8</option><option>F9</option><option>F10</option>
        </select></label><p>按住录音、松开发送。聚焦麦克风按钮时也可以按住空格或回车。</p>
        <label>自动聆听灵敏度<select value={settings?.vad_threshold ?? 0.45} onChange={event => void save({ vad_threshold: Number(event.target.value) })}>
          <option value="0.3">高</option><option value="0.45">标准</option><option value="0.65">低</option>
        </select></label><p>重新开启自动聆听后使用新灵敏度。</p>
      </fieldset>
      {!local && <VoiceBinding key={role.id + ':' + role.timeline} role={role} desktop={desktop} active={ready} />}
    </div>
  </>;
}

const PARTNER_LOCATION: Record<PartnerLocation, string> = {
  easel: '未打开', opening: '正在打开', desktop: '已打开', returning: '正在返回画架',
};

function StagePage({ desktop, partnerLocation }: { desktop: DesktopState; partnerLocation: PartnerLocation }) {
  const { busy, save, status } = usePreferenceAction(desktop);
  const settings = desktop.settings;
  return <>
    <fieldset className="preferences-fields" disabled={busy || !settings}>
      <legend>画架与信纸</legend>
      <label className="preferences-check"><input type="checkbox" checked={settings?.power_saver ?? false} onChange={event => void save({ power_saver: event.target.checked })} />省电</label>
      <p>开启后暂停官图自动轮换，仍可手动换画。</p>
      <label>
        默认光线
        <select value={settings?.theme ?? 'timeline'} onChange={event => void save({ theme: event.target.value as NonNullable<typeof settings>['theme'] })}>
          <option value="timeline">跟随时间线</option>
          <option value="pre34">3.4 前 · 哀丽秘榭</option>
          <option value="v36_khaslana">3.4 后 · 重逢的黎明</option>
        </select>
      </label>
      <label>减少动态效果<select value={settings?.motion ?? 'system'} onChange={event => void save({ motion: event.target.value as NonNullable<typeof settings>['motion'] })}>
        <option value="system">跟随系统</option><option value="reduce">始终减少</option><option value="full">保留画架转场</option>
      </select></label>
    </fieldset>
    <fieldset className="preferences-fields" disabled={busy || !settings}>
      <legend>桌面伙伴</legend>
      <dl className="preferences-data"><dt>桌面窗口</dt><dd>{PARTNER_LOCATION[partnerLocation]}</dd></dl>
      <label className="preferences-check"><input type="checkbox" checked={settings?.partner_active_during_work ?? false}
        onChange={event => void save({ partner_active_during_work: event.target.checked })} />工作时也让桌面上的他动起来</label>
      <p>画架切到麦田小屋时，伙伴窗默认停帧。开启后以每秒 20 帧运行；省电模式仍会暂停伙伴窗。</p>
    </fieldset>
    {status}
  </>;
}
