import { open } from '@tauri-apps/plugin-dialog';
import { ArrowLeft, Cable, Film, Images, Mic, Palette, ScanLine, Settings2, Smartphone } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/protocol';
import type { PhainonTimeline, PreferencePatch, TimelineId } from '../../shared/protocol';
import { artworkUrl, decodeArtwork, frameCrop, listPaintings, NARROW_BLEED, NARROW_FADE } from './EaselArtwork';
import type { Frame } from './EaselArtwork';
import { paintEdge } from './EaselEdge';
import { ConnectionSettingsPanel } from './connections';
import type { CardSummary } from './library';
import { inspectGallery, TIMELINE_TITLES } from './settings-state';
import type { useDesktopPreferences } from './settings-state';
import { StudioPage, VoiceBinding } from './settings-studio';
import './settings.css';

const PAGES = {
  studio: { title: '画室', icon: Palette, lead: '为白厄与导入角色整理服装、音色和表情。' },
  gallery: { title: '素材', icon: Images, lead: '整理本地官图，为两段时间线挑选舞台背景。' },
  connections: { title: '连接', icon: Cable, lead: '为角色对话和古代机械分别选择模型与连接。' },
  voice: { title: '声音', icon: Mic, lead: '调整听写、朗读与录音按键。' },
  remote: { title: '远程', icon: Smartphone, lead: '查看手机能否连接这台电脑上的白厄。' },
  stage: { title: '舞台', icon: Film, lead: '调整画架用电、信纸光色和界面动效。' },
} as const;
export type SettingsPageId = keyof typeof PAGES;
type DesktopState = ReturnType<typeof useDesktopPreferences>;

export function SettingsView({ firstPage, timeline, characterId, connected, connectionError, desktop, close, canStart,
  onCard, onTimeline, onAssets, onConnections }: {
  firstPage: SettingsPageId; timeline: TimelineId; characterId: string; connected: boolean; connectionError?: string;
  desktop: DesktopState; close: () => void; canStart: boolean; onCard: (card: CardSummary) => void;
  onTimeline: (id: PhainonTimeline) => void; onAssets: () => void; onConnections: () => void;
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
    <SettingsBanner timeline={timeline === 'default' || !desktop.settings || desktop.settings.theme === 'timeline'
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
            aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}><item.icon size={16} aria-hidden="true" />{item.title}</button>)}
        </nav>
        <section className="preferences-page" aria-labelledby="preferences-page-title">
          <header className="preferences-page-heading"><h2 id="preferences-page-title">{selected.title}</h2><p>{selected.lead}</p></header>
          {!connected && connectionError ? <p role="alert" className="preferences-service-error">{connectionError}</p> : null}
          {desktop.error ? <p role="alert" className="preferences-service-error">{desktop.error} <button className="button quiet" onClick={desktop.retry}>重试读取设置</button></p> : null}
          <div className="preferences-grid" data-page={page}>
            {page === 'studio' ? <StudioPage current={role} preferences={desktop.settings} onSaved={desktop.setSettings}
              connected={connected} canStart={canStart} onStart={onCard} onTimeline={onTimeline} onAssets={onAssets} /> : null}
            {page === 'gallery' ? <GalleryPage desktop={desktop} /> : null}
            {page === 'connections' ? connected ? <ConnectionSettingsPanel onSaved={onConnections} footer={connectionFooter} /> : <p>连接 Sidecar 后读取本机设置。</p> : null}
            {page === 'voice' ? <><VoicePage desktop={desktop} /><VoiceBinding role={role} preferences={desktop.settings} onSaved={desktop.setSettings} active={connected} /></> : null}
            {page === 'remote' ? <RemotePage /> : null}
            {page === 'stage' ? <StagePage desktop={desktop} /> : null}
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
    if (timeline === 'default') return;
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
  const { act, busy, save, status } = usePreferenceAction(desktop);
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
    <fieldset className="preferences-fields" disabled={!settings || busy}>
      <legend>3D 舞台背景</legend>
      <p>从通过扫描的图片中选择。3D 舞台启用后读取这些背景。</p>
      {Object.entries(TIMELINE_TITLES).map(([key, title]) => {
        const timeline = key as PhainonTimeline;
        const selected = settings?.backdrops[timeline] ?? '';
        const images = scan?.images ?? [];
        return <label key={timeline}>{title}<select value={selected} onChange={event => void save({ backdrops: { ...settings?.backdrops, [timeline]: event.target.value } })}>
          <option value="">默认背景</option>{selected && !images.includes(selected) ? <option>{selected}</option> : null}
          {images.map(file => <option key={file}>{file}</option>)}
        </select></label>;
      })}
    </fieldset>
  </>;
}

function VoicePage({ desktop }: { desktop: DesktopState }) {
  const { busy, save, status } = usePreferenceAction(desktop);
  const settings = desktop.settings;
  return <fieldset className="preferences-fields" disabled={busy || !settings}>
    <legend>识别与合成</legend>
    <dl className="preferences-data"><dt>语音识别与合成</dt><dd>DashScope</dd><dt>服务配置</dt><dd>{!settings ? '正在读取' : !settings.voice_available ? '当前语音服务不受支持' : settings.voice_key_set ? '已配置凭据' : '未配置凭据'}</dd></dl>
    <p>通过本机环境配置 DashScope 凭据。此页只显示配置状态。</p>
    <label>按住说话快捷键<select value={settings?.ptt_key ?? 'off'} onChange={event => void save({ ptt_key: event.target.value as NonNullable<typeof settings>['ptt_key'] })}>
      <option value="off">关闭全窗快捷键</option><option>F8</option><option>F9</option><option>F10</option>
    </select></label><p>在对话窗口按住录音、松开发送。使用屏幕上的麦克风按钮时，也可以按住空格或回车。</p>
    <label>自动聆听灵敏度<select value={settings?.vad_threshold ?? 0.45} onChange={event => void save({ vad_threshold: Number(event.target.value) })}>
      <option value="0.3">高</option><option value="0.45">标准</option><option value="0.65">低</option>
    </select></label><p>重新开启自动聆听后使用新灵敏度。</p>{status}
  </fieldset>;
}

function StagePage({ desktop }: { desktop: DesktopState }) {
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
      </select></label>{status}
    </fieldset>
    <section className="preferences-fields" aria-label="桌面伙伴">
      <h3>桌面伙伴</h3><dl className="preferences-data"><dt>桌面窗口</dt><dd>尚未启用</dd><dt>工作时也让桌面上的他动起来</dt><dd>桌面伙伴可用后开放</dd></dl>
    </section>
  </>;
}

function RemotePage() {
  return <>
    <section className="preferences-fields" aria-label="手机配对"><h3>手机配对</h3><p>当前版本尚未启用远程服务。服务启动后才会显示配对二维码。</p>
      <dl className="preferences-data"><dt>隧道状态</dt><dd>未启用</dd><dt>隧道地址</dt><dd>无</dd></dl></section>
    <section className="preferences-fields" aria-label="已配对设备"><h3>已配对设备</h3><p>当前没有可管理的远程设备。</p></section>
  </>;
}
