import { useEffect, useState } from 'react';
import { errorText, request, type DshProbeResult } from '../../shared/protocol';
import './runtime-health.css';

const pending = new Map<string, Promise<DshProbeResult>>();
export function inspectRuntime(path?: string) {
  const key = path ?? '\0';
  let job = pending.get(key);
  if (!job) {
    job = request('settings.connections.probe', { dsh_exe: path }).finally(() => pending.delete(key));
    pending.set(key, job);
  }
  return job;
}

export function useRuntimeHealth(enabled: boolean, path?: string) {
  const [value, set] = useState<DshProbeResult>();
  useEffect(() => {
    set(undefined);
    if (!enabled) return;
    let generation = 0;
    function refresh() {
      const current = ++generation;
      void inspectRuntime(path).then(result => {
        if (generation === current) set(result);
      }, cause => {
        if (generation === current) set({ ready: false, found: false, path: path ?? '', stage: 'process',
          error: { code: 'PROBE_FAILED', message: errorText(cause) } });
      });
    }
    const timer = window.setTimeout(refresh, path === undefined ? 0 : 400);
    window.addEventListener('focus', refresh);
    window.addEventListener('phainon-runtime-changed', refresh);
    return () => {
      ++generation;
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('phainon-runtime-changed', refresh);
    };
  }, [enabled, path]);
  return [value, set] as const;
}

export function RuntimeHealth({ probe }: { probe?: DshProbeResult }) {
  if (!probe) return <p role="status">正在检查本机运行环境…</p>;
  const plugin = probe.plugin;
  const version = probe.version?.['@deepseek-ai/dsh'];
  const current = plugin?.version === plugin?.catalogVersion;
  return <div className="runtime-health" role="status">
    <div data-problem={!probe.ready}>
      <strong>DeepSeek Harness <small>必选</small></strong>
      <span>{version} {probe.ready ? probe.compatibility === 'unverified' ? '兼容范围内 · 尚未验证' : '已就绪' : probe.error?.message}</span>
      <small>{probe.ready ? `内置 Node ${probe.node?.version ?? '未知'} · 编程执行与订阅对话`
        : '可继续使用标准 API 聊天。请检查安装路径或使用下方官方下载入口。'}</small>
    </div>
    <div data-problem={!!plugin?.version && !plugin.available}>
      <strong>订阅插件 <small>可选</small></strong>
      <span>{!plugin ? '等待检查 DSH' : plugin.available ? `${plugin.version} · ${current ? '符合验证基线' : '兼容范围内'}` : <>{plugin.version} {plugin.error}</>}</span>
      <small>{plugin ? `最低 ${plugin.minimum} · 验证基线 ${plugin.catalogVersion}。在 DSH 的插件页管理，读取模型列表可核对线路注册。权限和额度以实际连接为准。` : '使用标准 API 无需安装。'}</small>
    </div>
  </div>;
}
