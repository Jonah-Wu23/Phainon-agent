import { useEffect, useRef, useState } from 'react';
import { Folder } from 'lucide-react';
import type { Approval, SidecarEvent } from '../../shared/protocol';
import { watchDesktopFontErrors } from '../../shared/fonts';
import type { DesktopFontFailure } from '../../shared/fonts';

export function LetterSession({ project, title, expanded, onClick }: {
  project?: string; title: string; expanded: boolean; onClick: () => void;
}) {
  return <button type="button" className="letter-project" aria-expanded={expanded} title={project ? `${project} / ${title}` : title} onClick={onClick}>
    <Folder className="letter-project-icon" size={15} aria-hidden="true" />
    {project ? <><span className="letter-project-name">{project}</span><span className="letter-project-divider" aria-hidden="true">/</span></> : null}
    <span className="letter-conversation-title">{title}</span>
  </button>;
}

export function useLetterSignals(conversationId: string | undefined, approvals: readonly Approval[]) {
  const current = useRef({ id: conversationId, approvalTimes: new Map<string, number>() });
  const [accepted, setAccepted] = useState<{ conversationId: string; id: string; requestedAt: number; acceptedAt: number }>();
  const [speaking, setSpeaking] = useState<Record<string, string | undefined>>({});
  const [fontErrors, setFontErrors] = useState<DesktopFontFailure[]>([]);
  useEffect(() => watchDesktopFontErrors(failure => {
    setFontErrors(previous => previous.some(entry => entry.family === failure.family && entry.weight === failure.weight)
      ? previous : [...previous, failure]);
  }), []);
  useEffect(() => {
    if (current.current.id !== conversationId) {
      current.current = { id: conversationId, approvalTimes: new Map() };
      setAccepted(undefined);
    }
    const times = current.current.approvalTimes;
    for (const approval of approvals) {
      if (!times.has(approval.approval_id)) times.set(approval.approval_id, performance.now());
    }
    for (const id of times.keys()) {
      if (!approvals.some(approval => approval.approval_id === id)) times.delete(id);
    }
  }, [conversationId, approvals]);
  function capture(frame: SidecarEvent) {
    if (frame.event === 'voice.playback.state') {
      const { conversation_id, state, message_id } = frame.payload;
      setSpeaking(previous => ({ ...previous, [conversation_id]: state === 'playing' ? message_id : undefined }));
    }
  }
  function approvalReceipt(id: string) {
    const { id: conversation, approvalTimes } = current.current;
    const requestedAt = approvalTimes.get(id);
    const acceptedAt = performance.now();
    return () => {
      if (conversation && requestedAt !== undefined && current.current.id === conversation) {
        setAccepted({ conversationId: conversation, id, requestedAt, acceptedAt });
      }
    };
  }
  return { capture, approvalReceipt, fontErrors, speaking: conversationId ? speaking[conversationId] : undefined,
    accepted: accepted?.conversationId === conversationId ? accepted : undefined };
}

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const dateClock = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

const day = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });

export function LetterDate({ at, previous, dateOnly }: { at?: string; previous?: string; dateOnly?: boolean }) {
  if (!at) return null;
  const date = new Date(at);
  const before = previous ? new Date(previous) : undefined;
  if (!Number.isFinite(+date) || (before && +date - +before < 20 * 60_000)) return null;
  const label = dateOnly ? day.format(date)
    : before?.toDateString() === date.toDateString() ? clock.format(date) : dateClock.format(date);
  return <time className="letter-date" dateTime={at}><span>{label}</span></time>;
}
