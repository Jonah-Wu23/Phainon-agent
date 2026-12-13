import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { Download, Mail, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/protocol';
import './desktop-update.css';

type Offer = { version: string; notes: string | null; ready: boolean };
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

  const start = useCallback(async (kind: Operation, work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setOperation(kind);
    setFailure(undefined);
    try { await work(); }
    catch (cause) { setFailure(errorText(cause)); }
    finally { running.current = false; setOperation(undefined); }
  }, []);

  const check = useCallback(() => start('check', async () => {
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
    setOffer(await invoke<Offer | null>('update_check'));
  }), [start]);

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
    if (!version) return;
    function checkIfDue() {
      if (!running.current && Date.now() - Number(localStorage.getItem(LAST_CHECK_KEY)) >= DAILY_CHECK) void check();
    }
    checkIfDue();
    const timer = window.setInterval(checkIfDue, 60 * 1000);
    return () => window.clearInterval(timer);
  }, [check, version]);

  function download() {
    return start('download', async () => {
      setProgress(undefined);
      const channel = new Channel<Progress>();
      channel.onmessage = setProgress;
      await invoke('update_download', { progress: channel });
      setOffer(current => current && { ...current, ready: true });
    });
  }

  function install(drafts: Record<string, string>) {
    return start('install', async () => {
      await invoke('update_install', { drafts });
    });
  }

  return { version, offer, operation, progress, failure, check, download, install };
}

export type DesktopUpdateState = ReturnType<typeof useDesktopUpdate>;

export function UpdateLetter({ update, open }: { update: DesktopUpdateState; open: () => void }) {
  if (!update.offer) return null;
  return <div className="update-letter">
    <Mail size={19} aria-hidden="true" />
    <div><strong>白厄的更新信笺</strong><small>{update.offer.ready ? `版本 ${update.offer.version} 已准备安装` : `版本 ${update.offer.version} 已送达`}</small></div>
    <button type="button" className="button quiet" onClick={open}>拆阅</button>
  </div>;
}

function megabytes(bytes: number) { return `${Math.round(bytes / (1024 * 1024))} MB`; }

export function DesktopUpdatePage({ update, drafts }: { update: DesktopUpdateState; drafts: Record<string, string> }) {
  const { version, offer, operation, progress, failure } = update;
  const downloading = operation === 'download';
  const status = operation === 'check' ? '正在检查更新' : operation === 'install' ? '正在保存进度并准备重启'
    : downloading ? progress?.verifying ? '正在验证安装包签名' : '正在下载更新'
    : offer?.ready ? '签名已验证，可以安装' : offer === null ? '已是最新版本' : undefined;

  return <section className="preferences-group update-page" aria-label="桌面软件更新">
    {version ? <p>当前版本 <strong>{version}</strong></p> : <p>桌面版本暂不可读。</p>}
    {offer ? <><h3>版本 {offer.version}</h3>{offer.notes ? <div className="update-notes">{offer.notes}</div> : null}</> : null}
    {downloading && progress && !progress.verifying ? <div className="update-progress">
      <progress aria-label="下载进度" max={progress.total ?? undefined} value={progress.total ? progress.bytes : undefined} />
      <span>{megabytes(progress.bytes)}{progress.total ? ` / ${megabytes(progress.total)}` : ''}</span>
    </div> : null}
    {failure ? <p className="preferences-service-error" role="alert">{failure}</p> : status ? <p role="status">{status}</p> : null}
    {offer?.ready ? <p>安装会保存草稿并重启白厄。正在执行或等待审批的任务结束后即可安装。</p> : null}
    <div className="preferences-actions update-actions">
      <button type="button" className="button quiet" disabled={!!operation || !version} onClick={() => void update.check()}><RotateCw size={15} />检查更新</button>
      {offer ? offer.ready ? <button type="button" className="button primary" disabled={!!operation} onClick={() => void update.install(drafts)}>重启并安装</button>
        : <button type="button" className="button primary" disabled={!!operation} onClick={() => void update.download()}><Download size={16} />{failure ? '继续下载' : '下载更新'}</button> : null}
    </div>
  </section>;
}
