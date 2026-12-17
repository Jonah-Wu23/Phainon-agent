import { useEffect, useState } from 'react';
import { errorText, onSidecarEvent, request } from '../../shared/protocol';
import type { RemoteMode, RemoteStatus, RemoteArtwork, TimelineId } from '../../shared/protocol';
import { listPaintings } from './EaselArtwork';
import { officialPortraitRecipes } from './avatar-paint';

const STATE = { off: '未开启', starting: '正在建立隧道', ready: '可连接', failed: '连接失败' } as const;

export function useRemoteSelection(conversationId: string | undefined, timeline: TimelineId, gallery: string, connected: boolean) {
  useEffect(() => {
    if (!connected) return;
    let current = true;
    async function select() {
      const target = { conversation_id: conversationId ?? null };
      if (!conversationId || (timeline !== 'pre34' && timeline !== 'v36_khaslana')) { await request('remote.select', target); return; }
      let artwork: (RemoteArtwork & { file: string }) | undefined;
      try {
        const paintings = await listPaintings(!!gallery);
        const art = paintings(timeline, 'strip')[0];
        if (art) {
          const { file, title, fx, fy, stripX, stripY, stripZoom } = art;
          artwork = { file, title, fx, fy, stripX, stripY, stripZoom };
        }
      } finally {
        if (current) await request('remote.select', { ...target, artwork, portraits: officialPortraitRecipes(timeline) });
      }
    }
    void select().catch(cause => console.error('远程信笺同步失败', cause));
    return () => { current = false; };
  }, [conversationId, timeline, gallery, connected]);
}

export function RemoteSettings({ connected }: { connected: boolean }) {
  const [status, setStatus] = useState<RemoteStatus>();
  const [mode, setMode] = useState<Exclude<RemoteMode, 'off'>>('lan');
  const [ip, setIp] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [pendingRevoke, setPendingRevoke] = useState<string>();
  useEffect(() => {
    if (!connected) return;
    let current = true;
    async function load() {
      const result = await request('remote.status', {});
      if (!current) return;
      setStatus(result);
      if (result.mode !== 'off') setMode(result.mode);
      if (result.lan_ip) setIp(result.lan_ip);
    }
    const subscription = onSidecarEvent(frame => {
      if (frame.event === 'remote.status.changed') void load().catch(cause => { if (current) setFailure(errorText(cause)); });
    });
    void subscription.then(load).catch(cause => { if (current) setFailure(errorText(cause)); });
    return () => {
      current = false;
      void subscription.then(stop => stop(), cause => console.error('订阅远程状态失败', cause));
    };
  }, [connected]);
  useEffect(() => {
    if (!status?.pairing) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void request('remote.status', {}).then(next => { if (current) setStatus(next); },
        cause => { if (current) setFailure(errorText(cause)); });
    }, Math.max(0, Date.parse(status.pairing.expires_at) - Date.now() + 40));
    return () => { current = false; window.clearTimeout(timer); };
  }, [status?.pairing]);

  async function run(action: () => Promise<RemoteStatus>) {
    setBusy(true); setFailure('');
    try { setStatus(await action()); }
    catch (cause) { setFailure(errorText(cause)); }
    finally { setBusy(false); }
  }
  function configure(target: RemoteMode, selectedIp = ip || status?.interfaces[0]?.ip) {
    return run(() => request('remote.configure', { mode: target, lan_ip: target === 'lan' ? selectedIp : undefined }));
  }
  const disabled = !connected || !status || busy;
  const enabled = !!status && status.mode !== 'off';
  const selected = ip || status?.interfaces[0]?.ip || '';
  return <>
    <fieldset className="preferences-fields" disabled={disabled}>
      <legend>手机配对</legend>
      <label className="preferences-check"><input type="checkbox" checked={enabled} onChange={event => void configure(event.target.checked ? mode : 'off')} />开启远程</label>
      <label>连接方式<select value={mode} onChange={event => {
        const next = event.target.value === 'tunnel' ? 'tunnel' : 'lan';
        setMode(next);
        if (enabled) void configure(next);
      }}><option value="lan">局域网</option><option value="tunnel">Cloudflare Quick Tunnel</option></select></label>
      {mode === 'lan' && <>
        <label>局域网接口<select value={selected} onChange={event => {
          setIp(event.target.value);
          if (enabled) void configure('lan', event.target.value);
        }}>
          {!status?.interfaces.length && <option value="">没有可用的 IPv4 接口</option>}
          {status?.interfaces.map(item => <option key={item.ip} value={item.ip}>{item.name} · {item.ip}</option>)}
        </select></label>
        <p>局域网使用 HTTP，请仅在信任的网络开启。浏览器内录音需要 HTTPS，可通过公网隧道录音。</p>
      </>}
      <dl className="preferences-data preferences-remote-data"><dt>远程状态</dt><dd>{status ? STATE[status.state] : '正在读取'}</dd>
        <dt>打开地址</dt><dd>{status?.address ? <code>{status.address}</code> : '—'}</dd></dl>
      {status?.error && <p className="preferences-note" role="alert">{status.error}</p>}
      <div className="preferences-actions">
        <button type="button" className="button quiet" disabled={status?.state !== 'ready'} onClick={() => void run(() => request('remote.issue', {}))}>
          {status?.pairing ? '刷新配对码' : '生成配对码'}
        </button>
        {status?.state === 'failed' && <button type="button" className="button quiet" onClick={() => void configure(mode)}>重试连接</button>}
      </div>
      {failure && <p className="preferences-note" role="alert">{failure}</p>}
    </fieldset>
    <fieldset className="preferences-fields" disabled={disabled}>
      <legend>手机扫码与设备</legend>
      {status?.pairing && <div className="preferences-pairing">
        <img width="130" height="130" src={status.pairing.qr} alt="手机配对二维码" />
        <div><span>配对码</span><strong>{status.pairing.code}</strong><small>有效至 {new Date(status.pairing.expires_at).toLocaleTimeString()}</small></div>
      </div>}
      <h3>已配对设备</h3>
      {!status?.devices.length ? <p>还没有已配对设备。</p> : <ul className="preferences-remote-devices">
        {status.devices.map(device => <li key={device.device_id}>
          <div><strong>{device.name}</strong><small>最近活跃 · {new Date(device.last_seen_at).toLocaleString()}</small></div>
          {pendingRevoke === device.device_id ? <div className="preferences-actions">
            <button type="button" className="button primary" onClick={() => void run(async () => {
              const next = await request('remote.revoke', { device_id: device.device_id });
              setPendingRevoke(undefined); return next;
            })}>确认吊销</button>
            <button type="button" className="button quiet" onClick={() => setPendingRevoke(undefined)}>取消</button>
          </div> : <button type="button" className="button quiet" onClick={() => setPendingRevoke(device.device_id)}>吊销</button>}
        </li>)}
      </ul>}
    </fieldset>
  </>;
}
