import { useCallback, useState } from 'react';
import type { SidecarEvent, Message } from '../../../shared/protocol';

type Touch = Extract<SidecarEvent, { event: 'user.touch' }>;
type Session = { facts: Record<string, Touch>; failureTurns: Record<number, string> };
const zones = { head: '头顶', face: '脸颊', eyes: '眼睛', hand: '手', shoulder: '肩膀', body: '身体' };
const gestures = { tap: '轻点', double_tap: '双击', long_press: '长按', drag: '拖动' };

export function useTouchLetters() {
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const capture = useCallback((frames: SidecarEvent[]) => {
    const relevant = frames.filter(frame => frame.event === 'user.touch' || frame.event === 'conversation.failed');
    if (!relevant.length) return;
    setSessions(previous => {
      const next = { ...previous };
      for (const frame of relevant) {
        const { conversation_id } = frame.payload;
        const entries = next[conversation_id] ?? { facts: {}, failureTurns: {} };
        if (frame.event === 'user.touch') {
          const { message_id } = frame.payload;
          if ((entries.facts[message_id]?.storage_cursor ?? -1) >= frame.storage_cursor) continue;
          next[conversation_id] = { ...entries, facts: { ...entries.facts, [message_id]: frame } };
        } else if (frame.payload.turn_id) {
          next[conversation_id] = { ...entries, failureTurns: { ...entries.failureTurns, [frame.storage_cursor]: frame.payload.turn_id } };
        }
      }
      return next;
    });
  }, []);
  function merge(session: string, messages: Message[], name: string) {
    const facts = sessions[session]?.facts;
    if (!facts) return messages;
    const merged = [...messages];
    for (const { payload } of Object.values(facts)) {
      const { message_id, timestamp, count, gesture, hit_zone } = payload;
      const text = '触摸记录 · ' + gestures[gesture] + name + '的' + zones[hit_zone] + (count > 1 ? ' × ' + count : '');
      const at = merged.findIndex(message => !message.timestamp || Date.parse(message.timestamp) > Date.parse(timestamp));
      merged.splice(at < 0 ? merged.length : at, 0, { message_id, role: 'user', text, timestamp });
    }
    return merged;
  }
  function anchorFailures<T extends { cursor: number; sourceId?: string }>(session: string, failures: T[]) {
    const entries = sessions[session];
    if (!entries) return failures;
    return failures.map(failure => {
      const sourceId = entries.failureTurns[failure.cursor];
      return sourceId && entries.facts[sourceId] ? { ...failure, sourceId } : failure;
    });
  }
  return { capture, merge, anchorFailures };
}
