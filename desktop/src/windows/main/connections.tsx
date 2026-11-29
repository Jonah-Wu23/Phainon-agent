import { open } from '@tauri-apps/plugin-dialog';
import { ExternalLink, FolderOpen, RefreshCw } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { errorText, request } from '../../shared/protocol';
import type { ConnectionChannel, ConnectionProfile, ConnectionSettings, ConnectionTarget, ModelRoute, ProfilePatch } from '../../shared/protocol';

const CHANNELS: Record<ConnectionChannel, string> = { standard_api: '标准 API / 本地模型', dsh_subscription: '第三方订阅适配（DSH）' };
const TARGETS: Record<ConnectionTarget, string> = { dialogue: '角色对话', execution: '编程执行' };
const PROVIDERS = { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', openrouter: 'OpenRouter', ollama: 'Ollama（本地）' };
const targets = ['dialogue', 'execution'] as const;
type Keys = Partial<Record<ConnectionTarget, string>>;
type Models = Partial<Record<ConnectionTarget, ModelRoute[]>>;
type Notice = { text: string; error?: boolean };

// 分类取自订阅插件的供应线路指南，未知线路仅显示本机目录提供的标识。
const NONPUBLIC_ROUTES = new Set(['claude-subscription', 'antigravity-acp', 'aws-quick', 'workbuddy-subscription', 'qoder']);
const SUBSCRIPTION_ROUTES = new Set(['codex-chatgpt', 'kimi-code', 'minimax-code', 'glm-coding-plan',
  'step-code', 'command-code', 'cline-pass', 'opendesign', 'qianwen-token-plan']);
function routeRisk(provider: string) {
  if (NONPUBLIC_ROUTES.has(provider)) return '非公开协议 · 服务条款、风控与中断风险';
  if (SUBSCRIPTION_ROUTES.has(provider)) return '第三方订阅适配 · 需核对服务条款和授权范围';
  if (provider === 'claude-api') return '标准 Anthropic API 协议 · 服务端以本机配置为准';
  return '授权类别与风险等级未核验，请在 DSH 中确认';
}

export function ConnectionSettingsPanel({ onSaved, footer }: { onSaved: () => void; footer: HTMLDivElement | null }) {
  const formId = useId();
  const [saved, setSaved] = useState<ConnectionSettings>();
  const [draft, setDraft] = useState<ConnectionSettings>();
  const [keys, setKeys] = useState<Keys>({});
  const [models, setModels] = useState<Models>({});
  const [directory, setDirectory] = useState<ModelRoute[]>();
  const [detected, setDetected] = useState<string>();
  const [pending, setPending] = useState('');
  const busy = !!pending;
  const [notice, setNotice] = useState<Notice>();
  const [reload, setReload] = useState(0);
  const dirty = saved !== draft || Object.keys(keys).length > 0;
  useEffect(() => {
    let disposed = false;
    void request('settings.connections.get', {}).then(settings => {
      if (!disposed) { setSaved(settings); setDraft(settings); setNotice(undefined); }
    }, cause => { if (!disposed) setNotice({ text: errorText(cause), error: true }); });
    return () => { disposed = true; };
  }, [reload]);
  async function perform(label: string, action: () => Promise<void>) {
    setPending(label); setNotice(undefined);
    try { await action(); }
    catch (cause) { setNotice({ text: errorText(cause), error: true }); }
    finally { setPending(''); }
  }
  if (!draft) return <section aria-label="双通道设置">
    <p role={notice ? 'alert' : 'status'}>{notice?.text ?? '正在读取连接设置…'}</p>
    {notice ? <button type="button" className="button quiet" onClick={() => { setNotice(undefined); setReload(reload + 1); }}>重新读取</button> : null}
  </section>;
  const settings = draft;
  const independent = settings.share_dialogue ? ['dialogue'] as const : targets;
  const shareChanged = settings.share_dialogue !== saved?.share_dialogue;
  function changeProfile(target: ConnectionTarget, patch: Partial<ConnectionProfile>) {
    setDraft({ ...settings, [target]: { ...settings[target], ...patch } });
  }
  function changeChannel(target: ConnectionTarget, channel: ConnectionChannel) {
    setKeys(previous => { const next = { ...previous }; delete next[target]; return next; });
    setModels(previous => { const next = { ...previous }; delete next[target]; return next; });
    const old = saved?.[target];
    if (old?.channel === channel) setDraft({ ...settings, [target]: old });
    else setDraft({ ...settings, [target]: { channel, provider: '', model: '', base_url: '', api_key_set: false, reasoning_effort: null } });
  }
  function setDshPath(path: string) { setDraft({ ...settings, dsh_exe: path }); setDetected(undefined); setDirectory(undefined); }
  function profile(target: ConnectionTarget): ProfilePatch {
    const { api_key_set: _storedKey, ...fields } = settings[target];
    return keys[target] === undefined ? fields : { ...fields, api_key: keys[target] };
  }
  async function saveSettings() {
    const { effective_after_active_turn, ...result } = await request('settings.connections.save', {
      dsh_exe: settings.dsh_exe, share_dialogue: settings.share_dialogue,
      dialogue: profile('dialogue'), execution: profile('execution'),
    });
    setSaved(result); setDraft(result); setKeys({}); setModels({}); onSaved();
    setNotice({ text: effective_after_active_turn ? '已保存，当前回合结束后生效。' : '连接设置已保存。' });
  }
  function getModels(target: ConnectionTarget) {
    return perform('正在读取' + TARGETS[target] + '的模型…', async () => {
      const rows = await request('settings.connections.models', { target, dsh_exe: settings.dsh_exe, profile: profile(target) });
      setModels(previous => ({ ...previous, [target]: rows }));
      setNotice({ text: TARGETS[target] + '：读取到 ' + rows.length + ' 个模型。' });
    });
  }
  function test(target: ConnectionTarget) {
    return perform('正在检测' + TARGETS[target] + '连接…', async () => {
      const params = { target, dsh_exe: settings.dsh_exe, profile: profile(settings.share_dialogue ? 'dialogue' : target) };
      const result = await request('settings.connections.test', params);
      setNotice({ text: TARGETS[target] + '连接通过：' + result.provider + ' / ' + result.model });
    });
  }
  function binding(target: ConnectionTarget) {
    const row = settings[target];
    const standard = row.channel === 'standard_api';
    const list = models[target];
    return <fieldset key={target} disabled={busy}>
      <legend>{TARGETS[target]}</legend>
      {standard ? <>
        <label>提供方<select value={row.provider} onChange={event => {
          const provider = event.target.value;
          setKeys(previous => { const next = { ...previous }; delete next[target]; return next; });
          setModels(previous => { const next = { ...previous }; delete next[target]; return next; });
          changeProfile(target, { provider, model: '', base_url: '', api_key_set: provider === saved?.[target].provider && saved[target].api_key_set });
        }}><option value="">选择提供方</option>{Object.entries(PROVIDERS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          {row.provider && !Object.hasOwn(PROVIDERS, row.provider) ? <option value={row.provider}>{row.provider}</option> : null}</select></label>
        <label>API 地址<input type="url" value={row.base_url} placeholder="留空使用提供方默认地址" onChange={event => changeProfile(target, { base_url: event.target.value })} /></label>
        <label>API 密钥<input type="password" autoComplete="new-password" value={keys[target] ?? ''}
          placeholder={row.api_key_set ? '已配置，变更来源后需重新填写' : row.provider === 'ollama' ? '本地默认无需密钥' : '尚未配置'}
          onChange={event => {
            const value = event.target.value;
            setKeys(previous => { const next = { ...previous }; if (value) next[target] = value; else delete next[target]; return next; });
          }} /></label>
        {row.api_key_set ? <button type="button" className="button quiet" aria-pressed={keys[target] === ''} onClick={() => setKeys(previous => {
          const next = { ...previous }; if (next[target] === '') delete next[target]; else next[target] = ''; return next;
        })}>{keys[target] === '' ? '取消清除密钥' : '清除已保存密钥'}</button> : null}
      </> : <label>订阅线路<input value={row.provider} onChange={event => changeProfile(target, { provider: event.target.value })} /></label>}
      <label>模型<input value={row.model} onChange={event => changeProfile(target, { model: event.target.value })} /></label>
      {list?.length ? <label>选择已读取的模型<select value="" onChange={event => {
        const option = list[Number(event.target.value)]; if (option) changeProfile(target, option);
      }}><option value="" disabled>选择模型</option>{list.map((item, index) => <option key={item.provider + ':' + item.model} value={index}>{item.provider} / {item.model}</option>)}</select></label> : null}
      <div className="preferences-actions preferences-connection-actions">
        <button type="button" className="button quiet" disabled={!row.model || (target === 'execution' && shareChanged)} onClick={() => void test(target)}>检测连通</button>
        <button type="button" className="button connection-link" disabled={target === 'execution' && shareChanged} onClick={() => void getModels(target)}>读取模型列表</button>
      </div>
    </fieldset>;
  }
  const grouped = new Map<string, string[]>();
  for (const route of directory ?? []) grouped.set(route.provider, [...(grouped.get(route.provider) ?? []), route.model]);
  return <><form id={formId} className="connection-settings preferences-connections" aria-label="双通道设置" onSubmit={event => {
    event.preventDefault();
    if (!busy && dirty) void perform('正在保存连接设置…', saveSettings);
  }}>
    <fieldset disabled={busy}>
      <legend>模型绑定</legend>
      <label className="settings-check"><input type="checkbox" checked={settings.share_dialogue} onChange={event => setDraft({ ...settings, share_dialogue: event.target.checked })} />编程执行共用角色对话模型</label>
      <div className="preferences-connections-grid">{independent.map(target => <label key={target}>{TARGETS[target]}<select value={settings[target].channel} onChange={event => changeChannel(target, event.target.value as ConnectionChannel)}>
        {Object.entries(CHANNELS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>)}{settings.share_dialogue ? <div className="connection-shared-model"><p>共用模型后，编程仍由古代机械执行。</p>
        <button type="button" className="button connection-link" disabled={!settings.dialogue.model || shareChanged} onClick={() => void test('execution')}>检测编程执行连通</button></div> : null}</div>
    </fieldset>
    <div className="preferences-connections-grid">
      <section className="connection-channel" aria-labelledby="connection-standard-title">
        <header><h3 id="connection-standard-title">{CHANNELS.standard_api}</h3><p>通过提供方的标准 API 或本机 Ollama 连接。</p></header>
        {independent.filter(t => settings[t].channel === 'standard_api').map(binding)}
      </section>
      <section className="connection-channel" aria-labelledby="connection-subscription-title">
        <header><h3 id="connection-subscription-title">{CHANNELS.dsh_subscription}</h3><p>线路与模型由本机 DSH 提供，使用前请核对服务条款和授权范围。</p></header>
        {independent.filter(t => settings[t].channel === 'dsh_subscription').map(binding)}
        <fieldset disabled={busy}>
          <legend>本机 DSH</legend>
          <label>DSH 路径<input value={settings.dsh_exe} placeholder="留空时自动查找" onChange={event => setDshPath(event.target.value)} /></label>
          <div className="preferences-actions preferences-connection-actions">
            <button type="button" className="button quiet" onClick={() => void perform('正在探测本机 DSH…', async () => {
              const result = await request('settings.connections.probe', { dsh_exe: settings.dsh_exe });
              if (!result.found) { setDetected(undefined); throw result.error ?? new Error('未找到 DSH 可执行文件。'); }
              setDetected(result.path);
            })}>探测本机 DSH</button>
            <button type="button" className="button connection-link" onClick={() => void perform('正在读取本机订阅线路…', async () => {
              setDirectory(await request('settings.connections.models', { channel: 'dsh_subscription', dsh_exe: settings.dsh_exe }));
            })}><RefreshCw size={13} />读取本机线路</button>
          </div>
          {detected ? <p role="status" className="preferences-path">已找到：{detected}</p> : null}
          {directory ? <details open><summary>{grouped.size} 条线路 · {directory.length} 个模型</summary><ul className="preferences-failures">
            {[...grouped].map(([provider, list]) => <li key={provider}><strong>{provider}</strong><small>{routeRisk(provider)}</small><small>{list.join('、')}</small></li>)}
          </ul></details> : null}
          <details className="connection-tools">
            <summary>选择路径与管理授权</summary>
            <div className="preferences-actions">
              <button type="button" className="button connection-link" onClick={() => void perform('正在选择便携目录…', async () => {
                const path = await open({ title: '选择 DSH 便携目录', directory: true, multiple: false }); if (path) setDshPath(path);
              })}><FolderOpen size={14} />选择便携目录</button>
              <button type="button" className="button connection-link" onClick={() => void perform('正在选择程序…', async () => {
                const path = await open({ title: '选择 DSH 可执行文件', filters: [{ name: '可执行文件', extensions: ['exe'] }], multiple: false }); if (path) setDshPath(path);
              })}>选择程序</button>
              <button type="button" className="button connection-link" onClick={() => void perform('正在打开桌面版 DSH…', async () => {
                await request('settings.connections.open_destination', { destination: 'desktop', dsh_exe: detected ?? settings.dsh_exe });
                setNotice({ text: '已请求打开桌面版 DSH。请前往「设置 → 订阅服务」管理授权。' });
              })}><ExternalLink size={13} />打开桌面版 DSH</button>
              <button type="button" className="button connection-link" onClick={() => void perform('正在打开下载页…', async () => {
                await request('settings.connections.open_destination', { destination: 'download' });
                setNotice({ text: '已请求在浏览器中打开 DeepSeek 官方下载页。' });
              })}><ExternalLink size={13} />官方下载安装</button>
            </div>
          </details>
        </fieldset>
      </section>
    </div>
  </form>{footer ? createPortal(
    <footer className="connection-save">
      <div className="connection-save-status">
        <p>{dirty ? '有未保存的更改' : '连接设置无待保存的更改'}</p>
        {pending || notice ? <p role={notice?.error ? 'alert' : 'status'}>{pending || notice?.text}</p> : null}
      </div>
      <button className="button primary" type="submit" form={formId} disabled={busy || !dirty}>保存连接设置</button>
    </footer>, footer) : null}</>;
}
