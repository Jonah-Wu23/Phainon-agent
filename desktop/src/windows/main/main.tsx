import { createRoot } from 'react-dom/client';
import { App } from './App';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import '../../shared/fonts.css';
import './styles.css';

if (isTauri()) {
  const subscription = getCurrentWindow().onMoved(({ payload: { x, y } }) => {
    window.dispatchEvent(new CustomEvent('phainon:window-moved', {
      detail: { x, y, time: performance.now() },
    }));
  });
  if (import.meta.hot) import.meta.hot.dispose(() => void subscription.then(unlisten => unlisten()));
}

function DesktopRoot() {
  useEffect(() => {
    if (isTauri()) void invoke('main_window_ready').catch(console.error);
  }, []);
  return <App />;
}

createRoot(document.getElementById('root')!, {
  onUncaughtError(error, info) {
    console.error(error, info);
    if (isTauri()) void invoke('main_window_failed').catch(console.error);
  },
}).render(<DesktopRoot />);
