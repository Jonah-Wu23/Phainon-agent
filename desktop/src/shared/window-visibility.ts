import { getCurrentWindow } from '@tauri-apps/api/window';

export function observeWindowVisibility(onChange: (visible: boolean) => void) {
  const win = getCurrentWindow();
  let version = 0;
  let disposed = false;
  const changed = async () => {
    const request = ++version;
    const minimized = await win.isMinimized();
    if (disposed || request !== version) return;
    onChange(!document.hidden && !minimized);
  };
  const report = (cause: unknown) => console.error('读取舞台窗口状态失败', cause);
  const update = () => { void changed().catch(report); };
  document.addEventListener('visibilitychange', update);
  const subscriptions = [win.onResized(update), win.onFocusChanged(update)];
  void Promise.all(subscriptions).then(update, report);
  return () => {
    disposed = true;
    document.removeEventListener('visibilitychange', update);
    for (const subscription of subscriptions) void subscription.then(unlisten => unlisten(), report);
  };
}
