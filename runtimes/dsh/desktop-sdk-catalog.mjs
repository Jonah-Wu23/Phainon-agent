const subscription = '@eddyskywalker/dsh-chatgpt-subscription';
const subscriptionId = 'dsh-chatgpt-subscription';
const providerIdPattern = /^(?:llm-|dsh-[a-z0-9-]*provider$)/i;
const providerNamePattern = /(?:^|[/@])(?:dsh-llm(?:-|$)|llm-[^/]+|dsh-[a-z0-9-]*provider(?:$|\/)|dsh-chatgpt-subscription(?:$|\/))/i;
const secretEnvPattern = /TOKEN|SECRET|AUTH|KEY|CREDENTIAL|PASSWORD|PASSWD|COOKIE|SESSION/i;

// 透传 Provider 配置及 Loader 表达式，预设同步由独立 profile 管理。
export function subscriptionConfig(config) {
  const isolation = { syncAgentPresets: false, progressUpdates: false, advisorFeatureEnabled: false,
    advisorEnabled: false, planModePipeline: false, mediaTools: false, noAnswerResume: false };
  return typeof config?.__jsExpr === 'string'
    ? { __jsExpr: `({...(${config.__jsExpr}), ...${JSON.stringify(isolation)}})` }
    : { ...config, ...isolation };
}

export function isProviderId(id) {
  return typeof id === 'string' && (id === subscriptionId || providerIdPattern.test(id));
}

// 只保留桌面 profile 的 Provider 行，以及其中与 Provider 相关的 insert 行。
export function selectProviderPatches(rows, { includeSubscription = true } = {}) {
  const selected = [];
  for (const row of rows) {
    if (row.insert) {
      const insert = row.insert.filter(entry => {
        const id = typeof entry?.id === 'string' ? entry.id : '';
        const name = typeof entry?.name === 'string' ? entry.name : '';
        if (id === subscriptionId || name === subscription || name === `${subscription}/config`) {
          // 启动器已插入所选 profile 的插件，仅把桌面配置应用到该实例。
          if (includeSubscription) {
            const { id: _, name: __, ...settings } = entry;
            selected.push({ ...settings, id: subscriptionId });
          }
          return false;
        }
        if (name.startsWith(`${subscription}/`)) return false;
        return isProviderId(id) || providerNamePattern.test(name);
      });
      if (insert.length) selected.push({ ...row, insert });
      continue;
    }
    if (row.id === subscriptionId) {
      if (includeSubscription) selected.push(row);
      continue;
    }
    if (isProviderId(row.id)) selected.push(row);
  }
  return selected;
}

// 桌面 llm-pi-ai 行可能来自普通配置或 Loader 表达式；在内存中合并，不复制认证库。
export function mergePiAiConfig(config, providers) {
  const extra = providers && typeof providers === 'object' && !Array.isArray(providers) ? providers : {};
  if (!config) return { providers: extra };
  if (typeof config.__jsExpr === 'string') {
    return {
      __jsExpr: `({...(${config.__jsExpr}), providers: {...((${config.__jsExpr}).providers ?? {}), ...${JSON.stringify(extra)}}})`,
    };
  }
  if (typeof config !== 'object') return { providers: extra };
  const base = config.providers && typeof config.providers === 'object' && !Array.isArray(config.providers)
    ? config.providers
    : {};
  return { ...config, providers: { ...base, ...extra } };
}

export function safeError(error, env = process.env) {
  const fragments = [];
  for (const [name, value] of Object.entries(env)) {
    if (secretEnvPattern.test(name) && typeof value === 'string') {
      fragments.push(...value.split(/\r?\n/).filter(fragment => fragment.length >= 4));
    }
  }
  let text = typeof error?.message === 'string'
    ? error.message
    : String(error?.code ?? error?.name ?? error ?? '未知错误');
  for (const fragment of fragments.sort((a, b) => b.length - a.length)) {
    text = text.split(fragment).join('[redacted]');
  }
  text = text.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]');
  return text.replace(/\s+/g, ' ').trim().slice(0, 300) || '未知错误';
}

export function safeId(value) {
  const text = String(value ?? '');
  return /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(text) ? text : undefined;
}

export function readConfigurableProviders(read) {
  try {
    const providers = read();
    if (!Array.isArray(providers)) throw new Error('可配置线路目录返回非数组');
    return { providers, catalogError: null };
  } catch (error) {
    return { providers: [], catalogError: `可配置线路目录读取失败：${safeError(error)}` };
  }
}

export function mergeCatalogEntries({
  native = [], configurable = [], expected = [], catalogVersion = null,
} = {}) {
  const entries = [];
  const seen = new Set();
  const add = (id, fields) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    entries.push({ provider: id, models: [], ...fields });
  };
  for (const item of native) {
    const id = String(item?.id ?? '');
    add(id, {
      displayName: typeof item?.name === 'string' && item.name ? item.name : id,
      source: 'native', sourceVersion: null, registered: true, status: 'ok', error: null,
    });
  }
  for (const item of configurable) {
    const id = String(item?.provider ?? item?.id ?? '');
    add(id, {
      displayName: typeof item?.displayName === 'string' && item.displayName ? item.displayName : id,
      source: 'configurable', sourceVersion: null, registered: false,
      status: 'not-registered', error: null,
    });
  }
  for (const value of expected) {
    const id = String(value ?? '');
    add(id, {
      displayName: id, source: 'plugin-catalog', sourceVersion: catalogVersion,
      registered: false, status: 'not-registered', error: null,
    });
  }
  return entries;
}

async function withTimeout(promise, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('模型目录读取超时'), {code:'CATALOG_TIMEOUT'})), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function publicModel(model) {
  const tools = ['supported', 'unsupported', 'unknown'];
  if (typeof model === 'string') return model ? { id: model, tools: 'unknown' } : null;
  if (!model || typeof model !== 'object') return null;
  const id = typeof model.id === 'string' ? model.id : '';
  if (!id) return null;
  const entry = { id, tools: tools.includes(model.tools) ? model.tools : 'unknown' };
  for (const key of ['name', 'description', 'badge']) {
    if (typeof model[key] === 'string' && model[key]) entry[key] = model[key];
  }
  if (Array.isArray(model.inputModalities)) {
    entry.inputModalities = model.inputModalities.filter(value => typeof value === 'string');
  }
  return entry;
}

export async function listCatalog(entries, listModels, timeoutMs = 8000, priority = 'codex-chatgpt') {
  const ordered = [...entries].sort((a,b) => Number(b.provider === priority) - Number(a.provider === priority));
  const rows = await Promise.all(ordered.map(async entry => {
    if (!entry.registered) return entry;
    const started = performance.now();
    try {
      // 插件首次读取账号与远端目录共享请求。慢线路仍等待同一次请求，避免重复登录。
      const read = () => Promise.resolve().then(() => listModels(entry.provider));
      const request = read().catch(async error => {
        const code = error?.cause?.code ?? error?.code;
        if (!['ECONNRESET', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) throw error;
        process.stderr.write(`catalog-retry ${safeId(entry.provider)} ${code} ${safeError(error)}\n`);
        await new Promise(resolve => setTimeout(resolve, 300));
        return read();
      });
      const models = await withTimeout(request, entry.provider === priority ? 25000 : timeoutMs);
      if (!Array.isArray(models)) throw new Error('模型目录返回非数组');
      const rows = models.map(publicModel).filter(Boolean);
      return { ...entry, models: rows, status: rows.length ? 'ok' : 'empty' };
    } catch (error) {
      return { ...entry, models: [], status: error.code === 'CATALOG_TIMEOUT' ? 'timeout' : 'error', error: safeError(error) };
    } finally {
      if (process.env.PHAINON_CATALOG_TIMING === '1')
        process.stderr.write(`catalog ${safeId(entry.provider)} ${Math.round(performance.now()-started)}ms\n`);
    }
  }));
  const byId = new Map(rows.map(row => [row.provider, row]));
  return entries.map(entry => byId.get(entry.provider));
}
