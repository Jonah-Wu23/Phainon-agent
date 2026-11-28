import { createRoot } from 'react-dom/client';
import { App } from './App';
import { isTauri } from '@tauri-apps/api/core';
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

createRoot(document.getElementById('root')!).render(<App />);
