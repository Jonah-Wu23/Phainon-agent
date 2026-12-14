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

export function runtimeSummary(probe?: DshProbeResult) {
  if (!probe) return '正在检查 DeepSeek Harness…';
  if (!probe.ready) return '请检查 DSH。标准 API 可以独立聊天。';
  if (probe.plugin?.version && !probe.plugin.available) return '请检查订阅插件版本。标准 API 可以独立聊天。';
  if (probe.compatibility === 'unverified') return '当前版本未完整验证，请测试所选线路。';
  if (probe.compatibility !== 'verified') return '版本兼容性未确认，请查看连接设置。';
  return 'DSH 版本符合要求，请测试所选线路。';
}

export function RuntimeHealth({ probe }: { probe?: DshProbeResult }) {
  if (!probe) return <p role="status">正在检查本机运行环境…</p>;
  const plugin = probe.plugin;
  const version = probe.version?.['@deepseek-ai/dsh'];
  const current = plugin?.version === plugin?.catalogVersion || plugin?.version === plugin?.minimum;
  const unverified = probe.warnings?.some(item => item.package === '@deepseek-ai/dsh');
  return <div className="runtime-health" role="status">
    <div data-problem={!probe.ready}>
      <strong>DeepSeek Harness <small>编程与订阅需要</small></strong>
      <span>{version} {probe.ready ? unverified ? '兼容范围内 · 未完整验证' : '符合版本要求' : probe.error?.message}</span>
      <small>{probe.ready ? `内置 Node ${probe.node?.version ?? '未知'} · 编程执行与订阅对话`
        : '可继续使用标准 API 聊天。请检查安装路径或使用下方官方下载入口。'}</small>
    </div>
    <div data-problem={!!plugin?.version && !plugin.available}>
      <strong>订阅插件 <small>可选</small></strong>
      <span>{!plugin ? '等待检查 DSH' : plugin.available ? `${plugin.version} · ${current ? '符合版本要求' : '兼容范围内 · 未完整验证'}` : <>{plugin.version} {plugin.error}</>}</span>
      <small>{plugin ? `支持 ${plugin.minimum} 至 ${plugin.catalogVersion} 的正式版。读取模型列表可核对已注册的线路。` : '使用标准 API 无需安装。'}</small>
    </div>
  </div>;
}
