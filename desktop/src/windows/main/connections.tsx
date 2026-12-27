import { open } from '@tauri-apps/plugin-dialog';
import { ExternalLink, FolderOpen, RefreshCw } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RuntimeHealth, runtimeSummary, useRuntimeHealth, inspectRuntime } from './runtime-health';
import { errorText, request } from '../../shared/protocol';
import type {
  ConnectionChannel, ConnectionProfile, ConnectionSettings, ConnectionTarget,
  ConnectionTestResult, DshModelRoute, DshProbeResult, ProfilePatch,
} from '../../shared/protocol';

const CHANNELS: Record<ConnectionChannel, string> = { standard_api: '标准 API / 本地模型', dsh_subscription: '第三方订阅适配（DSH）' };
const TARGETS: Record<ConnectionTarget, string> = { dialogue: '角色对话', execution: '编程执行' };
const PROVIDERS = { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', openrouter: 'OpenRouter', ollama: 'Ollama（本地）' };
const targets = ['dialogue', 'execution'] as const;
type Keys = Partial<Record<ConnectionTarget, string>>;
type Models = Partial<Record<ConnectionTarget, DshModelRoute[]>>;
type Notice = { text: string; error?: boolean };
const TEST_NAMES = { dialogue: '文字回复', execution: '执行会话', tools: '只读工具' };
type TestKind = keyof typeof TEST_NAMES;
type TestHistory = Partial<Record<TestKind, Notice & { skipped?: boolean }>>;

// 分类取自订阅插件的供应线路指南，未知线路仅显示本机目录提供的标识。
const NONPUBLIC_ROUTES = new Set(['claude-subscription', 'aws-quick', 'workbuddy-subscription', 'qoder', 'codearts']);
const SUBSCRIPTION_ROUTES = new Set(['codex-chatgpt', 'kimi-code', 'minimax-code', 'glm-coding-plan',
  'step-code', 'command-code', 'cline-pass', 'opendesign', 'qianwen-token-plan']);
function routeRisk(provider: string) {
  if (provider === 'relayone') return 'MOSBRIDGE · 第三方中转线路，使用前请核对数据处理条款';
  if (provider === 'vercel-token-pass') return 'Vercel Token Pass · 通过 AI Gateway 使用，费用按账户套餐计算';
  if (provider === 'composio') return 'Composio Arena · 实验线路，使用前请核对会话授权与数据处理条款';
  if (provider === 'catalog-error') return '可配置线路目录读取失败 · 实际可用线路可能少于公开目录';
  if (provider === 'antigravity-acp') return 'Google 官方 ACP · 需本机 agy 登录 · 保留原生权限与拒审边界';
  if (provider === 'ollama') return 'Ollama Cloud 线路；不等同于本机 Ollama，密钥要求以线路为准';
  if (provider === 'opencode-zen') return '含免费免密钥模型；额度与授权以线路条款为准';
  if (NONPUBLIC_ROUTES.has(provider)) return '非公开协议 · 服务条款、风控与中断风险';
  if (SUBSCRIPTION_ROUTES.has(provider)) return '第三方订阅适配 · 需核对服务条款和授权范围';
  if (provider === 'claude-api') return '标准 Anthropic API 协议 · 服务端以本机配置为准';
  return '授权类别与风险等级未核验，请在 DSH 中确认';
}
const SOURCE_LABELS: Record<string, string> = {
  native: '原生已注册', configurable: '原生可配置目录', 'plugin-catalog': '插件公开目录',
  'standard-api': '标准 API',
};
const STATUS_LABELS: Record<string, string> = {
  ok: '目录正常', empty: '目录为空', error: '目录读取失败', timeout: '目录读取超时', 'not-registered': '未注册',
};
function checkSummary(result: ConnectionTestResult) {
  const checks = Object.entries(result.checks)
    .filter(([, check]) => check.ok !== null)
    .map(([name, check]) => check.detail ?? `${name} · ${check.status}${check.ok === false ? '（未通过）' : ''}`);
  const details = result.error ? [errorText(result.error), ...checks] : checks;
  return [`${result.provider} / ${result.model}`, ...details].join(' · ');
}
function probeStatus(probe: DshProbeResult) {
  if (!probe.ready) {
    return probe.compatibility === 'incompatible'
      ? '状态：不兼容版本（已在版本检查阶段阻断）'
      : '状态：' + probe.stage + ' 阶段未就绪';
  }
  if (probe.compatibility === 'unverified') return '兼容范围内，尚未完整验证。连接时将检查实际能力。';
  if (probe.compatibility === 'incompatible') return '状态：不兼容版本（已阻断）';
  if (probe.compatibility === 'unknown') return '状态：版本兼容性未确认';
  return '版本符合要求。连接时将检查实际能力。';
}
function versionList(version: Record<string, string>) {
  return Object.entries(version)
    .map(([name, value]) => name.replace('@deepseek-ai/', '') + ' ' + value)
    .join(' · ');
}

function catalogFailed(route: DshModelRoute) {
  return route.status === 'error' || route.status === 'timeout';
}

function selectable(route: DshModelRoute) {
  return route.registered && route.status === 'ok' && !!route.model;
}

function matchesBinding(route: DshModelRoute, profile: ConnectionProfile) {
  return profile.channel === 'dsh_subscription' && profile.provider === route.provider &&
    !!profile.model && profile.model === route.model;
}

function bindingStatus(rows: DshModelRoute[], profile: ConnectionProfile) {
  const provider = rows.filter(route => route.provider === profile.provider);
  const match = provider.find(route => matchesBinding(route, profile) && selectable(route));
  if (match) return '本机目录已列出此模型。';
  const issue = provider.find(route => route.status && route.status !== 'ok')?.status;
  if (issue) return `此线路${STATUS_LABELS[issue] ?? issue}。请在 DSH 中检查后重新读取。`;
  return provider.length ? '此线路未列出所选模型，请核对模型名称或重新选择。' : '本机目录未列出此线路，请检查 DSH 配置。';
}

export function ConnectionSettingsPanel({ onSaved, footer }: { onSaved: () => void; footer: HTMLDivElement | null }) {
  const formId = useId();
  const [saved, setSaved] = useState<ConnectionSettings>();
  const [draft, setDraft] = useState<ConnectionSettings>();
  const [keys, setKeys] = useState<Keys>({});
  const [models, setModels] = useState<Models>({});
  const [directory, setDirectory] = useState<DshModelRoute[]>();
  const [query, setQuery] = useState('');
  const [onlyListed, setOnlyListed] = useState(false);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [imagesOnly, setImagesOnly] = useState(false);
  const [boundOnly, setBoundOnly] = useState(false);
  const [probe, setProbe] = useRuntimeHealth(!!draft, draft?.dsh_exe);
  const [pending, setPending] = useState('');
  const busy = !!pending;
  const [notice, setNotice] = useState<Notice>();
  const [results, setResults] = useState<TestHistory>({});
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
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
  const subscriptions = independent.filter(target => settings[target].channel === 'dsh_subscription');
  const boundTargets = (route: DshModelRoute) => subscriptions.filter(target => matchesBinding(route, settings[target]));
  function clearFilters() {
    setQuery('');
    setOnlyListed(false);
    setErrorsOnly(false);
    setImagesOnly(false);
    setBoundOnly(false);
  }
  const shareChanged = settings.share_dialogue !== saved?.share_dialogue;
  function invalidate(target: ConnectionTarget) {
    setNotice(undefined);
    setResults(previous => {
      const next = { ...previous };
      delete next[target];
      if (target === 'execution' || settings.share_dialogue) {
        delete next.execution;
        delete next.tools;
      }
      return next;
    });
  }
  function changeProfile(target: ConnectionTarget, patch: Partial<ConnectionProfile>) {
    invalidate(target);
    if (patch.base_url !== undefined) setModels(previous => ({ ...previous, [target]: undefined }));
    setDraft({ ...settings, [target]: { ...settings[target], ...patch } });
  }
  function changeChannel(target: ConnectionTarget, channel: ConnectionChannel) {
    invalidate(target);
    setBoundOnly(false);
    setKeys(previous => { const next = { ...previous }; delete next[target]; return next; });
    setModels(previous => { const next = { ...previous }; delete next[target]; return next; });
    const old = saved?.[target];
    if (old?.channel === channel) setDraft({ ...settings, [target]: old });
    else setDraft({ ...settings, [target]: { channel, provider: '', model: '', base_url: '', api_key_set: false, reasoning_effort: null } });
  }
  function setDshPath(path: string) {
    if (path === settings.dsh_exe) return;
    if (settings.dialogue.channel === 'dsh_subscription') setResults({});
    else invalidate('execution');
    const pathOnly = saved && saved.dialogue === settings.dialogue && saved.execution === settings.execution
      && saved.share_dialogue === settings.share_dialogue;
    setDraft(pathOnly && saved.dsh_exe === path ? saved : { ...settings, dsh_exe: path });
    setProbe(undefined);
    setDirectory(undefined);
    clearFilters();
    setNotice(undefined);
  }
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
    window.dispatchEvent(new Event('phainon-runtime-changed'));
    setNotice({ text: effective_after_active_turn ? '已保存，当前回合结束后生效。' : '连接设置已保存。' });
  }
  function getModels(target: ConnectionTarget) {
    return perform('正在读取' + TARGETS[target] + '的模型…', async () => {
      const subscription = settings[target].channel === 'dsh_subscription';
      if (subscription) setDirectory(undefined);
      const rows = await request('settings.connections.models', { target, dsh_exe: settings.dsh_exe, profile: profile(target) });
      if (subscription) setDirectory(rows);
      else setModels(previous => ({ ...previous, [target]: rows }));
      setNotice({ text: `已读取 ${rows.filter(selectable).length} 个模型。请检测所选线路的连通性。` });
    });
  }
  async function check(kind: TestKind) {
    const target = kind === 'dialogue' ? 'dialogue' : 'execution';
    const outcome = await request('settings.connections.test', {
      target, dsh_exe: settings.dsh_exe, tools: kind === 'tools',
      profile: profile(settings.share_dialogue ? 'dialogue' : target),
    }).then(
      result => ({ text: checkSummary(result), error: !result.ok }),
      cause => ({ text: errorText(cause), error: true }),
    );
    setResults(previous => ({ ...previous, [kind]: outcome }));
    return !outcome.error;
  }
  function test(kind: TestKind) {
    const label = TEST_NAMES[kind];
    return perform(`正在检测${label}…`, async () => {
      setResults(previous => {
        const next = { ...previous, [kind]: undefined };
        if (kind === 'execution' && previous.tools?.skipped) delete next.tools;
        return next;
      });
      const ok = await check(kind);
      setNotice({ text: label + (ok ? '检测通过。' : '检测未通过，请查看对应的检测详情。'), error: !ok });
    });
  }
  function testAll() {
    return perform('1 / 3 · 正在检测文字回复…', async () => {
      setResults({});
      const failed: string[] = [];
      if (!await check('dialogue')) failed.push(TEST_NAMES.dialogue);
      if (!mounted.current) return;
      setPending('2 / 3 · 正在打开只读执行会话…');
      if (await check('execution')) {
        if (!mounted.current) return;
        setPending('3 / 3 · 正在检测只读工具…');
        if (!await check('tools')) failed.push(TEST_NAMES.tools);
      } else {
        failed.push(TEST_NAMES.execution);
        setResults(previous => ({ ...previous, tools: { skipped: true, text: '请先解决执行会话的连接问题。' } }));
      }
      setNotice(failed.length
        ? { text: failed.join('、') + '未通过，请展开对应的检测详情。', error: true }
        : { text: '三项检测全部通过。' });
    });
  }
  function testResult(kind: TestKind) {
    const result = results[kind];
    if (!result) return null;
    return <details key={kind} className="connection-result" open={result.error}>
      <summary>{TEST_NAMES[kind]} · {result.skipped ? '未执行' : result.error ? '未通过' : '通过'}</summary>
      <small role={result.error ? 'alert' : undefined}>{result.text}</small>
    </details>;
  }
  function editKey(target: ConnectionTarget, value: string | undefined) {
    invalidate(target);
    setModels(previous => ({ ...previous, [target]: undefined }));
    setKeys(previous => {
      const next = { ...previous };
      if (value === undefined) delete next[target];
      else next[target] = value;
      return next;
    });
  }
  function probeRuntime() {
    return perform('正在探测本机 DSH…', async () => {
      const result = await inspectRuntime(settings.dsh_exe);
      setProbe(result);
      if (!result.ready) throw result.error ?? new Error('桌面 DSH 尚未就绪。');
      setNotice({ text: runtimeSummary(result) });
    });
  }
  function executionRouteReady() {
    return settings.share_dialogue ? settings.dialogue.model : settings.execution.model;
  }
  function binding(target: ConnectionTarget) {
    const row = settings[target];
    const standard = row.channel === 'standard_api';
    const list = (standard ? models[target] : directory)?.filter(selectable);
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
          onChange={event => editKey(target, event.target.value || undefined)} /></label>
        {row.api_key_set ? <button type="button" className="button quiet" aria-pressed={keys[target] === ''}
          onClick={() => editKey(target, keys[target] === '' ? undefined : '')}>
          {keys[target] === '' ? '取消清除密钥' : '清除已保存密钥'}</button> : null}
      </> : <label>订阅线路<input value={row.provider} onChange={event => changeProfile(target, { provider: event.target.value })} /></label>}
      <label>模型<input value={row.model} onChange={event => changeProfile(target, { model: event.target.value })} /></label>
      {!standard && directory && row.provider && row.model &&
        <small role="status">{bindingStatus(directory, row)}</small>}
      {list?.length ? <label>选择已读取的模型<select value="" onChange={event => {
        const option = list[Number(event.target.value)];
        if (option) changeProfile(target, { provider: option.provider, model: option.model });
      }}><option value="" disabled>选择模型</option>{list.map((item, index) => <option key={item.provider + ':' + item.model} value={index}>{item.provider} / {item.model}</option>)}</select></label> : null}
      {target === 'execution' ? <p><small>编程助手通过本机桌面 DSH 执行任务。共用模型连接时仍使用 DSH 原生权限。</small></p> : null}
      <div className="preferences-actions preferences-connection-actions">
        <button type="button" className="button quiet" disabled={!row.model || (target === 'execution' && shareChanged)} onClick={() => void test(target)}>
          {target === 'execution' ? '检测执行（运行时 + SDK）' : '检测文字连通'}
        </button>
        {target === 'execution' ? <button type="button" className="button quiet" disabled={!row.model || shareChanged} onClick={() => void test('tools')}>只读工具检测</button> : null}
        <button type="button" className="button connection-link" disabled={target === 'execution' && shareChanged} onClick={() => void getModels(target)}>读取模型列表</button>
      </div>
      {testResult(target)}
      {target === 'execution' && testResult('tools')}
      {target === 'execution' ? <small>执行检测只打开只读会话。只读工具检测会调用模型并消耗额度，遇到审批不会自动放行。</small> : null}
    </fieldset>;
  }
  const grouped = new Map<string, DshModelRoute[]>();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const failedProviders = new Set(directory?.filter(catalogFailed).map(route => route.provider));
  const visible = (directory ?? []).filter(route => (!onlyListed || selectable(route)) &&
    (!errorsOnly || catalogFailed(route)) &&
    (!imagesOnly || route.input_modalities?.includes('image')) &&
    (!boundOnly || boundTargets(route).length > 0) &&
    terms.every(term => [route.provider, route.display_name, route.model, route.name]
      .some(value => value?.toLowerCase().includes(term))));
  for (const route of visible) {
    const group = grouped.get(route.provider);
    if (group) group.push(route);
    else grouped.set(route.provider, [route]);
  }
  const modelCount = visible.filter(selectable).length;
  return <><form id={formId} className="connection-settings preferences-connections" aria-label="双通道设置" onSubmit={event => {
    event.preventDefault();
    if (!busy && dirty) void perform('正在保存连接设置…', saveSettings);
  }}>
    <fieldset disabled={busy}>
      <legend>模型绑定</legend>
      <label className="settings-check"><input type="checkbox" checked={settings.share_dialogue} onChange={event => {
        invalidate('execution');
        setBoundOnly(false);
        setDraft({ ...settings, share_dialogue: event.target.checked });
      }} />编程执行共用角色对话模型</label>
      <div className="preferences-connections-grid">{independent.map(target => <label key={target}>{TARGETS[target]}<select value={settings[target].channel} onChange={event => changeChannel(target, event.target.value as ConnectionChannel)}>
        {Object.entries(CHANNELS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>)}{settings.share_dialogue ? <div className="connection-shared-model"><p>共用模型后，编程任务仍交给角色的编程助手。</p>
        <div className="preferences-actions">
          <button type="button" className="button quiet" disabled={!executionRouteReady() || shareChanged} onClick={() => void test('execution')}>检测执行（运行时 + SDK）</button>
          <button type="button" className="button quiet" disabled={!executionRouteReady() || shareChanged} onClick={() => void test('tools')}>只读工具检测</button>
        </div>
        {testResult('execution')}
        {testResult('tools')}
        <small>执行检测只打开只读会话。只读工具检测会调用模型并消耗额度，遇到审批不会自动放行。</small>
      </div> : null}</div>
      {shareChanged && <small role="status">请先保存共用设置，再检测编程执行。</small>}
      <div className="preferences-actions preferences-connection-actions">
        <button type="button" className="button quiet" disabled={shareChanged || !settings.dialogue.model.trim() || !executionRouteReady().trim()}
          onClick={() => void testAll()}>一键检测对话与工具</button>
        <small>按当前填写的模型依次检测。文字回复和只读工具会消耗额度，遇到审批会停止检测。</small>
      </div>
    </fieldset>
    <fieldset disabled={busy}>
      <legend>运行环境</legend>
      <RuntimeHealth probe={probe} settings={settings} />
      <label>DSH 路径<input value={settings.dsh_exe} placeholder="留空时自动查找" onChange={event => setDshPath(event.target.value)} /></label>
      <div className="preferences-actions preferences-connection-actions">
        <button type="button" className="button quiet" onClick={() => void probeRuntime()}>重新检测</button>
        {saved && saved.dsh_exe !== settings.dsh_exe &&
          <button type="button" className="button quiet" onClick={() => setDshPath(saved.dsh_exe)}>
            恢复已保存的 DSH 路径
          </button>}
        {probe?.ready && !probe.plugin?.available && <button type="button" className="button connection-link" onClick={() => void perform('正在打开插件说明…', async () => {
          await request('settings.connections.open_destination', { destination: 'plugin' });
        })}><ExternalLink size={13} />查看插件安装方法</button>}
        <button type="button" className="button connection-link" onClick={() => void perform('正在选择便携目录…', async () => {
          const path = await open({ title: '选择 DSH 便携目录', directory: true, multiple: false }); if (path) setDshPath(path);
        })}><FolderOpen size={14} />选择便携目录</button>
        <button type="button" className="button connection-link" onClick={() => void perform('正在选择程序…', async () => {
          const path = await open({ title: '选择 DSH 可执行文件', filters: [{ name: '可执行文件', extensions: ['exe'] }], multiple: false }); if (path) setDshPath(path);
        })}>选择程序</button>
        <button type="button" className="button connection-link" onClick={() => void perform('正在打开桌面版 DSH…', async () => {
          await request('settings.connections.open_destination', { destination: 'desktop', dsh_exe: probe?.path ?? settings.dsh_exe });
          setNotice({ text: '已请求打开桌面版 DSH。请前往「设置 → 订阅服务」管理授权。' });
        })}><ExternalLink size={13} />打开 DSH 管理订阅</button>
        <button type="button" className="button connection-link" onClick={() => void perform('正在打开下载页…', async () => {
          await request('settings.connections.open_destination', { destination: 'download' });
          setNotice({ text: '已请求在浏览器中打开 DeepSeek 官方下载页。' });
        })}><ExternalLink size={13} />查看 DSH 官方下载页</button>
      </div>
      {probe ? <details className="connection-channel"><summary>安装路径与版本详情</summary>
        <small>{probe.path ? '路径：' + probe.path : '未找到可执行文件'}</small>
        <small>{probeStatus(probe)}</small>
        {probe.range ? <small>支持 {probe.rangeLabel ?? probe.range} · 推荐版本 {probe.supported}</small> : null}
        {probe.version ? <small>核心版本：{versionList(probe.version)}</small> : null}
        {probe.version && new Set(Object.values(probe.version)).size > 1
          ? <small>核心包版本不一致，请重新安装同一版本的桌面 DSH。</small> : null}
        {probe.warnings?.length ? <small>未验证：{probe.warnings.map(warning => {
          const pkg = (warning.package ?? '未知包').replace('@deepseek-ai/', '');
          return `${pkg} 实际 ${warning.actual ?? '未知'}（基线 ${warning.verified ?? '未知'}，范围 ${warning.rangeLabel ?? warning.range ?? probe.rangeLabel ?? probe.range ?? '未声明'}）`;
        }).join('；')}。连接时将检查运行时能力。</small> : null}
        {probe.plugin?.dshRange ? <small>插件要求 DSH {probe.plugin.dshRange}</small> : null}
        {probe.error ? <small role="alert">{probe.error.message}</small> : null}
      </details> : null}
    </fieldset>
    <div className="preferences-connections-grid">
      <section className="connection-channel" aria-labelledby="connection-standard-title">
        <header><h3 id="connection-standard-title">{CHANNELS.standard_api}</h3><p>通过提供方的标准 API 或本机 Ollama 连接。</p></header>
        {independent.filter(t => settings[t].channel === 'standard_api').map(binding)}
      </section>
      <section className="connection-channel" aria-labelledby="connection-subscription-title">
        <header><h3 id="connection-subscription-title">{CHANNELS.dsh_subscription}</h3><p>线路与模型由本机 DSH 提供，使用前请核对服务条款和授权范围。</p></header>
        {subscriptions.map(binding)}
        <div className="preferences-actions preferences-connection-actions">
          <button type="button" disabled={busy} className="button connection-link" onClick={() => void perform('正在读取本机订阅线路…', async () => {
            setDirectory(undefined);
            const rows = await request('settings.connections.models', { channel: 'dsh_subscription', dsh_exe: settings.dsh_exe });
            setDirectory(rows);
            setNotice({ text: `已读取 ${rows.filter(selectable).length} 个已注册模型。请检测所选线路的连通性。` });
          })}><RefreshCw size={13} />读取本机线路</button>
        </div>
        {directory ? <details open><summary>{grouped.size} 条线路 · {modelCount} 个已注册模型</summary>
          <label>搜索线路或模型<input type="search" placeholder="用空格分开线路和模型名" value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }} /></label>
          <label className="settings-check"><input type="checkbox" checked={onlyListed}
            onChange={event => { setOnlyListed(event.target.checked); setErrorsOnly(false); }} />仅显示已注册且有模型的线路</label>
          {(failedProviders.size > 0 || errorsOnly) && <label className="settings-check">
            <input type="checkbox" checked={errorsOnly} onChange={event => {
              setOnlyListed(false);
              setImagesOnly(false);
              setBoundOnly(false);
              setErrorsOnly(event.target.checked);
            }} />只看读取失败的线路（{failedProviders.size}）</label>}
          <label className="settings-check"><input type="checkbox" checked={imagesOnly}
            onChange={event => { setImagesOnly(event.target.checked); setErrorsOnly(false); }} />仅显示声明支持图片输入的模型</label>
          {!!subscriptions.length && <label className="settings-check"><input type="checkbox" checked={boundOnly}
            onChange={event => { setBoundOnly(event.target.checked); setErrorsOnly(false); }} />只看当前选择</label>}
          {(query || onlyListed || imagesOnly || boundOnly || errorsOnly) &&
            <button type="button" className="button connection-link" onClick={clearFilters}>清除筛选</button>}
          {!visible.length && <p role="status">{directory.length ? '没有匹配的线路，请调整筛选条件。' : '本机目录为空。'}</p>}
          <ul className="preferences-failures">
          {[...grouped].map(([provider, list]) => <li key={provider}><strong>{provider === 'catalog-error' ? '可配置线路目录' : provider}</strong><small>{routeRisk(provider)}</small>
            {list.map(route => <small className="connection-route" key={route.provider + ':' + route.model}>
              <strong>{route.model || '（无模型）'}</strong>
              {route.name && route.name !== route.model && <> · {route.name}</>}
              {boundTargets(route).map(target => <b className="connection-bound" key={target}>
                {settings.share_dialogue ? '对话与执行共用' : TARGETS[target] + '已选'}
              </b>)}
              {route.input_modalities?.includes('image') && <span> · 模型声明支持图片输入</span>}
              <br />
              {(SOURCE_LABELS[route.source ?? ''] ?? route.source ?? '来源未知')
                + ' · ' + (STATUS_LABELS[route.status ?? ''] ?? route.status ?? '状态未知')
                + ' · 工具能力' + (route.tools === 'supported' ? '已声明支持' : route.tools === 'unsupported' ? '明确不支持' : '未知')
                + ' · 账号状态未知' + (route.error ? ' · ' + route.error : '')}
              {selectable(route) && subscriptions.map(target =>
                <button key={target} type="button" className="button quiet" disabled={busy}
                  aria-pressed={matchesBinding(route, settings[target])}
                  aria-label={`将 ${provider} / ${route.model} 用于${TARGETS[target]}`}
                  onClick={() => {
                    changeProfile(target, { provider, model: route.model });
                    setNotice({ text: `已为${TARGETS[target]}选择 ${provider} / ${route.model}，保存后生效。` });
                  }}>用于{TARGETS[target]}</button>)}
            </small>)}
          </li>)}
        </ul></details> : null}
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
