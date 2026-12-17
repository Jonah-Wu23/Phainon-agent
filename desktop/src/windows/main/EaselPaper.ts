import { useEffect, useRef, useState } from 'react';
import type { SetStateAction } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { flushSync } from 'react-dom';
import type { LightPreference, TimelineId } from '../../shared/protocol';
import type { Direction } from './EaselBrush.worker';
import './easel-transition.css';
import { hasGallery } from '../../shared/protocol';

interface Selection { id?: string; timeline: TimelineId }
const initial: Selection = { timeline: 'pre34' };
export const LETTER_SWEEP_CLOCK = 'letter-sweep-clock';

function lightFor(timeline: TimelineId, preference: LightPreference): TimelineId {
  return !hasGallery(timeline) || preference === 'timeline' ? timeline : preference;
}

export function useEaselPaper(onConversationChange: () => void, preference: LightPreference) {
  const [target, setTarget] = useState(initial);
  const [shown, setShown] = useState(initial);
  const [light, setLight] = useState(initial.timeline);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const restoring = useRef<Promise<Record<string, string>>>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    restoring.current ??= invoke('update_restore_drafts');
    void restoring.current.then(restored => {
      if (active) setDrafts(current => ({ ...restored, ...current }));
    }, cause => { if (active) console.error('更新草稿恢复失败', cause); });
    return () => { active = false; };
  }, []);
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
    const nextLight = lightFor(next.timeline, preference);
    if (nextLight === light || !hasGallery(next.timeline) || !hasGallery(shown.timeline)) {
      setLight(nextLight);
      commit(next);
    }
  }
  function settle(timeline: TimelineId) {
    const next = latest.current;
    if (timeline !== lightFor(next.timeline, preference)) return;
    setLight(timeline);
    if (next !== shown) commit(next);
  }
  function sweep(direction: Direction, duration: number) {
    const next = latest.current;
    const nextLight = lightFor(next.timeline, preference);
    if (direction === 'painting' || light === nextLight || nextLight !== (direction === 'ember' ? 'v36_khaslana' : 'pre34')) return;
    if (!document.startViewTransition) { settle(nextLight); return; }
    const root = document.documentElement;
    root.dataset.letterSweep = direction;
    root.style.setProperty('--letter-sweep-time', duration + 'ms');
    const transition = document.startViewTransition(() => {
      if (view.current === transition && latest.current === next) flushSync(() => settle(nextLight));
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
  return {
    targetLight: lightFor(target.timeline, preference),
    light,
    shown,
    select,
    settle,
    sweep,
    draft: shown.id ? drafts[shown.id] ?? '' : '',
    setDraft,
    drafts,
    forgetDraft: (id: string) => setDrafts(values => {
      const next = { ...values };
      delete next[id];
      return next;
    }),
  };
}
