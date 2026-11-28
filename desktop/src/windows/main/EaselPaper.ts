import { useRef, useState } from 'react';
import type { SetStateAction } from 'react';
import { flushSync } from 'react-dom';
import type { TimelineId } from '../../shared/protocol';
import type { Direction } from './EaselBrush.worker';
import './easel-transition.css';

interface Selection { id?: string; timeline: TimelineId }
const initial: Selection = { timeline: 'pre34' };
export const LETTER_SWEEP_CLOCK = 'letter-sweep-clock';

export function useEaselPaper(onConversationChange: () => void) {
  const [target, setTarget] = useState(initial);
  const [shown, setShown] = useState(initial);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const view = useRef<ViewTransition>(null);
  const latest = useRef(initial);
  const commit = (next: Selection) => {
    if (next.id !== shown.id) onConversationChange();
    setShown(next);
  };
  function select(next: Selection) {
    latest.current = next;
    view.current?.skipTransition();
    setTarget(next);
    if (next.timeline === shown.timeline || next.timeline === 'default' || shown.timeline === 'default') commit(next);
  }
  function settle(timeline: TimelineId) {
    const next = latest.current;
    if (timeline === next.timeline && next !== shown) commit(next);
  }
  function sweep(direction: Direction, duration: number) {
    const next = latest.current;
    if (direction === 'painting' || shown.timeline === next.timeline || next.timeline !== (direction === 'ember' ? 'v36_khaslana' : 'pre34')) return;
    if (!document.startViewTransition) { commit(next); return; }
    const root = document.documentElement;
    root.dataset.letterSweep = direction;
    root.style.setProperty('--letter-sweep-time', duration + 'ms');
    const transition = document.startViewTransition(() => {
      if (view.current === transition && latest.current === next) flushSync(() => commit(next));
    });
    view.current = transition;
    const clear = () => {
      if (view.current !== transition) return;
      view.current = null;
      delete root.dataset.letterSweep;
      root.style.removeProperty('--letter-sweep-time');
    };
    void transition.finished.then(clear, (cause: unknown) => {
      clear();
      console.error('信纸切换失败', cause);
    });
    return transition;
  }
  function setDraft(action: SetStateAction<string>) {
    const id = shown.id;
    if (id) setDrafts(values => ({ ...values, [id]: typeof action === 'function' ? action(values[id] ?? '') : action }));
  }
  return { target, shown, select, settle, sweep, draft: shown.id ? drafts[shown.id] ?? '' : '', setDraft };
}
