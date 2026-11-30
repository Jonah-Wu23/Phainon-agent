import { useCallback, useEffect, useRef, useState } from 'react';
import type { OpenConversation, RemoteArtwork, SidecarEvent } from '../shared/protocol';
import { initialState, reducer, type Conversation, type State } from '../windows/main/state';

export class RemoteError extends Error {
  constructor(public status: number, public code: string | number, message: string) {
    super(message);
    this.name = 'RemoteError';
  }
}

export async function sendRemote(path: string, options?: RequestInit): Promise<Response> {
  const url = new URL(path, window.location.href);
  if (url.origin !== window.location.origin) throw new TypeError('远程请求必须使用当前页面地址');
  const response = await fetch(url, { ...options, credentials: 'same-origin' });
  if (!response.ok) {
    const body = await response.text();
    let detail: { code: string | number; message: string };
    try {
      detail = JSON.parse(body);
    } catch {
      throw new RemoteError(response.status, response.status, body || response.statusText);
    }
    throw new RemoteError(response.status, detail.code, detail.message);
  }
  return response;
}

type Artwork = RemoteArtwork & { revision: number };
type Session = { conversation: Omit<OpenConversation, 'project_path'> | null; artwork: Artwork | null };
type Marker = { kind: 'ready' | 'replay-complete'; stream_id: string; conversation_id: string | null; storage_cursor: number };
type Status = 'connecting' | 'pairing' | 'ready' | 'offline';
type Journal = { cid: string | null; stream: string | null; cursor: number; frames: Map<number, SidecarEvent> };

export function useRemoteLink(): {
  conversation?: Conversation;
  artwork?: Artwork;
  status: Status;
  error?: string;
  pair: (code: string, name: string) => Promise<void>;
  reconnect: () => void;
} {
  const [conversation, setConversation] = useState<Conversation>();
  const [artwork, setArtwork] = useState<Artwork>();
  const [status, setStatus] = useState<Status>('connecting');
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const journal = useRef<Journal>({ cid: null, stream: null, cursor: 0, frames: new Map() });
  const reconnect = useCallback(() => setAttempt(value => value + 1), []);
  const pair = useCallback(async (code: string, name: string) => {
    try {
      await sendRemote('/remote/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, name }) });
      reconnect();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      throw cause;
    }
  }, [reconnect]);

  useEffect(() => {
    let active = true;
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let model: State = initialState;
    let retry = 0;
    let artworkRequest = 0;
    const controller = new AbortController();
    const publish = () => setConversation(journal.current.cid ? model.conversations[journal.current.cid] : undefined);
    const fail = (cause: unknown) => {
      if (!active) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      if (cause instanceof RemoteError && cause.status === 401) {
        setStatus('pairing');
        setConversation(undefined);
        setArtwork(undefined);
        return;
      }
      setStatus('offline');
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void connect(); }, Math.min(1000 * 2 ** retry++, 15000));
    };
    const refreshArtwork = async () => {
      const request = ++artworkRequest;
      try {
        const response = await sendRemote('/remote/session', { signal: controller.signal });
        const session: Session = await response.json();
        if (!active || request !== artworkRequest) return;
        if ((session.conversation?.conversation_id ?? null) !== journal.current.cid
          || (session.conversation?.event_stream_id ?? null) !== journal.current.stream) {
          reconnect();
          return;
        }
        setArtwork(session.artwork ?? undefined);
      } catch (cause) {
        if (!active || request !== artworkRequest) return;
        const previous = socket;
        socket = undefined;
        previous?.close();
        fail(cause);
      }
    };
    const connect = async () => {
      if (!active) return;
      ++artworkRequest;
      setStatus('connecting');
      try {
        const response = await sendRemote('/remote/session', { signal: controller.signal });
        const session: Session = await response.json();
        if (!active) return;
        const cid = session.conversation?.conversation_id ?? null;
        const stream = session.conversation?.event_stream_id ?? null;
        if (cid !== journal.current.cid || stream !== journal.current.stream) {
          journal.current = { cid, stream, cursor: 0, frames: new Map() };
        }
        model = session.conversation ? reducer(initialState, { type: 'open',
          conversation: { ...session.conversation, project_path: '' } }) : initialState;
        setArtwork(session.artwork ?? undefined);
        publish();
        const url = new URL('/remote/events', window.location.href);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        if (cid) url.searchParams.set('conversation_id', cid);
        url.searchParams.set('after', String(journal.current.cursor));
        const connection = new WebSocket(url);
        socket = connection;
        let replaying = true;
        let ready = false;
        let connectionFailure: unknown;
        connection.onmessage = event => {
          if (!active || socket !== connection) return;
          try {
            const frame: Marker | SidecarEvent = JSON.parse(event.data);
            if (frame.kind !== 'event') {
              if (frame.conversation_id !== cid || (cid !== null && frame.stream_id !== stream)) {
                reconnect();
                return;
              }
              if (frame.kind === 'ready') {
                ready = true;
                return;
              }
              if (!ready) throw new Error('事件连接未发送 ready');
              if (cid) model = reducer(model, { type: 'history', conversationId: cid,
                frames: [...journal.current.frames.values()] });
              journal.current.cursor = Math.max(journal.current.cursor, frame.storage_cursor);
              replaying = false;
              retry = 0;
              setError(undefined);
              setStatus('ready');
              publish();
              return;
            }
            if (!ready) throw new Error('事件连接未发送 ready');
            if (frame.payload.conversation_id !== cid) throw new Error('事件会话与当前信笺不一致');
            if (!replaying && frame.stream_id !== stream) {
              reconnect();
              return;
            }
            if (frame.event === 'remote.artwork.changed') {
              void refreshArtwork();
              return;
            }
            journal.current.frames.set(frame.storage_cursor, frame);
            if (replaying) return;
            journal.current.cursor = Math.max(journal.current.cursor, frame.storage_cursor);
            model = reducer(model, { type: 'event', frame });
            publish();
          } catch (cause) {
            connectionFailure = cause;
            setError(cause instanceof Error ? cause.message : String(cause));
            connection.close(4001);
          }
        };
        connection.onclose = event => {
          if (!active || socket !== connection) return;
          socket = undefined;
          if (event.code === 4401) {
            setStatus('pairing');
            setConversation(undefined);
            setArtwork(undefined);
            setError('设备授权已失效，请重新配对');
          } else if (event.code === 4000) {
            reconnect();
          } else {
            fail(connectionFailure ?? new Error(`事件连接已关闭（${event.code}）${event.reason ? `：${event.reason}` : ''}`));
          }
        };
      } catch (cause) {
        fail(cause);
      }
    };
    const online = () => reconnect();
    window.addEventListener('online', online);
    void connect();
    return () => {
      active = false;
      controller.abort();
      if (timer) clearTimeout(timer);
      socket?.close();
      window.removeEventListener('online', online);
    };
  }, [attempt, reconnect]);

  return { conversation, artwork, status, error, pair, reconnect };
}
