import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { Download, Mail, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/protocol';
import changelog from '../../../../CHANGELOG.md?raw';
import './desktop-update.css';

type Offer = { version: string; notes: string | null; ready: boolean; bytes: number | null };
type Progress = { bytes: number; total: number | null; verifying: boolean };
type Operation = 'check' | 'download' | 'install';
const DAILY_CHECK = 24 * 60 * 60 * 1000;
const LAST_CHECK_KEY = 'phainon.update.last-check';

export function useDesktopUpdate() {
  const [version, setVersion] = useState<string>();
  const [offer, setOffer] = useState<Offer | null>();
  const [operation, setOperation] = useState<Operation>();
  const [progress, setProgress] = useState<Progress>();
  const [failure, setFailure] = useState<string>();
  const running = useRef(false);
  const [automatic, setAutomatic] = useState(() => localStorage.getItem('phainon.update.auto') !== 'off');
  const [later, setLater] = useState<string>();
  const [paused, setPaused] = useState(false);
  const [blocked, setBlocked] = useState(false);

  const start = useCallback(async (kind: Operation, work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setOperation(kind);
    setFailure(undefined);
    setBlocked(false);
    try { await work(); }
    catch (cause) {
      const code = (cause as { code?: string })?.code;
      setBlocked(kind === 'install' && code === 'UPDATE_BUSY');
      if (kind !== 'check' && code && ['UPDATE_SIGNATURE', 'UPDATE_CACHE', 'UPDATE_SIZE', 'UPDATE_VERIFY', 'UPDATE_MISSING'].includes(code)) {
        setOffer(current => current && { ...current, ready: false });
        setProgress(undefined);
        setPaused(false);
      }
      setFailure(errorText(cause));
    }
    finally { running.current = false; setOperation(undefined); }
  }, []);

  const check = useCallback(() => start('check', async () => {
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
    const next = await invoke<Offer | null>('update_check');
    if (next?.version !== offer?.version) { setProgress(undefined); setPaused(false); }
    setOffer(next);
  }), [start, offer?.version]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void invoke<string>('update_version').then(value => {
      if (active) setVersion(value);
    }, error => {
      if (active) setFailure(errorText(error));
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!version || !automatic) return;
    function checkIfDue() {
      if (!running.current && Date.now() - Number(localStorage.getItem(LAST_CHECK_KEY)) >= DAILY_CHECK) void check();
    }
    checkIfDue();
    const timer = window.setInterval(checkIfDue, 60 * 1000);
    return () => window.clearInterval(timer);
  }, [check, version, automatic]);

  function download() {
    return start('download', async () => {
      setProgress(undefined);
      setPaused(false);
      const channel = new Channel<Progress>();
      channel.onmessage = setProgress;
      const complete = await invoke<boolean>('update_download', { progress: channel });
      if (!complete) { setPaused(true); return; }
      setOffer(current => current && { ...current, ready: true });
    });
  }

  function install(drafts: Record<string, string>) {
    return start('install', async () => {
      await invoke('update_install', { drafts });
    });
  }

  function toggle(value: boolean) {
    localStorage.setItem('phainon.update.auto', value ? 'on' : 'off');
    setAutomatic(value);
  }
  async function pause() {
    try { await invoke('update_pause'); }
    catch (cause) { setFailure(errorText(cause)); }
  }
  return { version, offer, operation, progress, failure, check, download, install,
    automatic, toggle, pause, paused, later, setLater, blocked };
}

export type DesktopUpdateState = ReturnType<typeof useDesktopUpdate>;

export function UpdateLetter({ update, open }: { update: DesktopUpdateState; open: () => void }) {
  if (!update.offer || (update.later === update.offer.version && update.operation !== 'download' && !update.offer.ready)) return null;
  return <div className="update-letter">
    <Mail size={19} aria-hidden="true" />
    <div><strong>新版来信 · {update.offer.version}</strong><small>{update.failure ? '更新未完成，查看原因' : update.offer.ready ? '已验证，等待安装' :
      update.progress?.verifying ? '正在验证签名' : update.progress ? (update.paused ? '已暂停 · ' : '') + megabytes(update.progress.bytes) + (update.progress.total ? ' / ' + megabytes(update.progress.total) : '') : '查看本次更新'}</small></div>
    {!update.operation && !update.offer.ready && <button type="button" className="button quiet" onClick={() => update.setLater(update.offer?.version)}>稍后提醒</button>}
    <button type="button" className="button primary" onClick={open}>拆阅来信</button>
  </div>;
}

function megabytes(bytes: number) { return `${Math.round(bytes / (1024 * 1024))} MB`; }

export function DesktopUpdatePage({ update, drafts, close }: { update: DesktopUpdateState; drafts: Record<string, string>; close: () => void }) {
  const { version, offer, operation, progress, failure } = update;
  const downloading = operation === 'download';
  const status = operation === 'check' ? '正在检查更新' : operation === 'install' ? '正在保存进度并准备重启'
    : downloading ? progress?.verifying ? '正在验证安装包签名' : '正在下载更新'
    : offer?.ready ? '签名已验证，可以安装' : update.paused ? '已暂停，下载进度已保存' : offer === null ? '已是最新版本' : undefined;

  return <section className="preferences-group update-page" aria-label="桌面软件更新">
    {version ? <div className="edition-stamp">
      <Mail size={32} aria-hidden="true" />
      <div><small>当前桌面版本</small><strong>{version}</strong></div>
      <details><summary>查看本次更新</summary><div className="update-notes">{changelog.split('## [' + version + ']')[1]?.split('\n## [')[0]?.trim()}</div></details>
    </div> : <p>桌面版本暂不可读。</p>}
    {offer ? <><h3>版本 {offer.version}</h3>{offer.notes ? <div className="update-notes">{offer.notes}</div> : null}</> : null}
    <label><input type="checkbox" checked={update.automatic} onChange={e => update.toggle(e.target.checked)} /> 每天自动检查更新</label>
    {(downloading || update.paused) && progress && !progress.verifying ? <div className="update-progress">
      <progress aria-label="下载进度" max={progress.total ?? undefined} value={progress.total ? progress.bytes : undefined} />
      <span>{megabytes(progress.bytes)}{progress.total ? ` / ${megabytes(progress.total)}` : ''}</span>
    </div> : null}
    {failure ? <p className="preferences-service-error" role="alert">{failure}</p> : status ? <p role="status">{status}</p> : null}
    {offer?.ready ? <p className="update-verified">签名已验证 · 安装会保存草稿并重启应用。请先完成当前任务和审批。</p> : null}
    <div className="preferences-actions update-actions">
      {update.blocked && <button type="button" className="button primary" onClick={close}>返回处理当前任务</button>}
      <button type="button" className="button quiet" disabled={!!operation || !version} onClick={() => void update.check()}><RotateCw size={15} />检查更新</button>
      {offer ? offer.ready ? <button type="button" className="button primary" disabled={!!operation} onClick={() => void update.install(drafts)}>重启并安装</button>
        : downloading ? <button type="button" className="button primary" disabled={progress?.verifying} onClick={() => void update.pause()}>暂停下载</button>
        : <button type="button" className="button primary" disabled={!!operation} onClick={() => void update.download()}><Download size={16} />{update.paused || (failure && progress) ? '继续下载' : failure ? '重新下载' : '下载更新'}{offer.bytes ? ' · ' + megabytes(offer.bytes) : ''}</button> : null}
    </div>
  </section>;
}
