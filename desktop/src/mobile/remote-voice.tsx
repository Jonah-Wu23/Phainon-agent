import { useEffect, useId, useRef, useState } from 'react';
import { FileAudio, Mic, Square, Volume2 } from 'lucide-react';

type Props = { conversationId: string; messageId?: string; disabled?: boolean; onError: (message: string) => void };
type Session = {
  controller: AbortController; context: AudioContext; stream?: MediaStream; recorder?: MediaRecorder;
  timer?: ReturnType<typeof setTimeout>; sources: Set<AudioBufferSourceNode>;
};

function release(session: Session) {
  session.controller.abort();
  clearTimeout(session.timer);
  if (session.recorder?.state === 'recording') session.recorder.stop();
  session.stream?.getTracks().forEach(track => track.stop());
  session.sources.forEach(source => source.stop());
  session.sources.clear();
  if (session.context.state !== 'closed') void session.context.close().catch(console.error);
}

async function wav(blob: Blob, context: AudioContext, recording: boolean) {
  const decoded = await context.decodeAudioData(await blob.arrayBuffer());
  if (!decoded.length || (!recording && decoded.duration > 120)) throw new Error('请使用不超过 120 秒的录音');
  const length = Math.min(120 * 16000, Math.ceil(decoded.duration * 16000));
  const offline = new OfflineAudioContext(1, length, 16000);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

async function checked(response: Response) {
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  return response;
}

export function RemoteVoice({ conversationId, messageId, disabled = false, onError }: Props) {
  const [state, setState] = useState<'idle' | 'starting' | 'recording' | 'sending' | 'playing'>('idle');
  const [error, setError] = useState('');
  const current = useRef<Session | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const errorHandler = useRef(onError);
  errorHandler.current = onError;
  const hintId = useId();
  const insecure = !window.isSecureContext;

  function stop() {
    const session = current.current;
    current.current = null;
    if (session) release(session);
    setState('idle');
  }

  useEffect(() => {
    setState('idle');
    setError('');
    return () => {
      const session = current.current;
      current.current = null;
      if (session) release(session);
    };
  }, [conversationId, messageId, disabled]);

  function begin(next: 'starting' | 'sending' | 'playing') {
    if (disabled || current.current) return null;
    const session: Session = { controller: new AbortController(), context: new AudioContext(), sources: new Set() };
    current.current = session;
    setError('');
    setState(next);
    return session;
  }

  function failure(cause: unknown, session: Session | null) {
    if (session && current.current !== session) return;
    const message = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    setError(message);
    errorHandler.current(message);
  }

  function finish(session: Session) {
    if (current.current !== session) return;
    current.current = null;
    release(session);
    setState('idle');
  }

  async function send(blob: Blob, session: Session, recording = false) {
    if (current.current !== session) return;
    setState('sending');
    const body = await wav(blob, session.context, recording);
    if (current.current !== session) return;
    await checked(await fetch(`/remote/voice/input?conversation_id=${encodeURIComponent(conversationId)}`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'audio/wav' },
      body, signal: session.controller.signal,
    }));
  }

  async function record() {
    let session: Session | null = null;
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('麦克风需要 HTTPS 或 localhost；请使用下方的录音文件入口');
      }
      session = begin('starting');
      if (!session) return;
      await session.context.resume();
      if (current.current !== session) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
      if (current.current !== session) { stream.getTracks().forEach(track => track.stop()); return; }
      session.stream = stream;
      const recorder = new MediaRecorder(stream);
      session.recorder = recorder;
      const parts: Blob[] = [];
      const recording = new Promise<Blob>((resolve, reject) => {
        recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
        recorder.onerror = event => reject('error' in event ? event.error : new Error('浏览器录音失败'));
        recorder.onstop = () => resolve(new Blob(parts, { type: recorder.mimeType }));
      });
      recorder.start(250);
      setState('recording');
      session.timer = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, 120000);
      const blob = await recording;
      clearTimeout(session.timer);
      stream.getTracks().forEach(track => track.stop());
      if (current.current === session) await send(blob, session, true);
    } catch (cause) { failure(cause, session); }
    finally { if (session) finish(session); }
  }

  async function importFile(file: File) {
    let session: Session | null = null;
    try {
      session = begin('sending');
      if (!session) return;
      await session.context.resume();
      await send(file, session);
    } catch (cause) { failure(cause, session); }
    finally { if (session) finish(session); }
  }

  async function play() {
    let session: Session | null = null;
    try {
      if (!messageId) return;
      session = begin('playing');
      if (!session) return;
      const active = session;
      await active.context.resume();
      const response = await checked(await fetch(`/remote/voice/${encodeURIComponent(messageId)}?conversation_id=${encodeURIComponent(conversationId)}`, {
        credentials: 'same-origin', signal: active.controller.signal,
      }));
      if (response.headers.get('X-Phainon-Audio') !== 'pcm-s16le;rate=24000;channels=1' || !response.body) {
        throw new Error('语音响应格式错误：需要 24 kHz 单声道 PCM16');
      }
      const reader = response.body.getReader();
      let pending: number | null = null;
      let scheduled = active.context.currentTime;
      let count = 0;
      let drained = Promise.resolve();
      try {
        while (current.current === active) {
          const { value, done } = await reader.read();
          if (done) break;
          const bytes: Uint8Array = new Uint8Array(value.length + (pending === null ? 0 : 1));
          if (pending !== null) bytes[0] = pending;
          bytes.set(value, pending === null ? 0 : 1);
          pending = bytes.length % 2 ? bytes[bytes.length - 1]! : null;
          const size = Math.floor(bytes.length / 2);
          if (!size) continue;
          const buffer = active.context.createBuffer(1, size, 24000);
          const samples = buffer.getChannelData(0);
          const view = new DataView(bytes.buffer);
          for (let i = 0; i < size; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
          const source = active.context.createBufferSource();
          source.buffer = buffer;
          source.connect(active.context.destination);
          active.sources.add(source);
          drained = new Promise<void>(resolve => {
            source.onended = () => { active.sources.delete(source); source.disconnect(); resolve(); };
          });
          scheduled = Math.max(scheduled, active.context.currentTime + 0.04);
          source.start(scheduled);
          scheduled += buffer.duration;
          count += size;
          if (scheduled - active.context.currentTime > 2) await drained;
        }
        if (current.current !== active) return;
        if (pending !== null || !count) throw new Error('语音数据不完整或为空');
        await drained;
      } finally { reader.releaseLock(); }
    } catch (cause) { failure(cause, session); }
    finally { if (session) finish(session); }
  }

  const busy = state !== 'idle';
  return <div className="voice-controls">
    <div className="voice-keys">
      <button type="button" className="voice-key voice-ptt" disabled={disabled || (busy && state !== 'recording')}
        aria-pressed={state === 'recording'} aria-describedby={hintId}
        onClick={() => state === 'recording' ? current.current?.recorder?.stop() : void record()}>
        {state === 'recording' ? <Square size={14} /> : <Mic size={14} />}
        {state === 'recording' ? '停止并发送' : '录音'}
      </button>
      <button type="button" className="voice-key" title="导入或录制音频" aria-label="导入或录制音频"
        disabled={disabled || busy} onClick={() => input.current?.click()}><FileAudio size={15} /></button>
      <input ref={input} type="file" accept="audio/*" capture="user" hidden aria-label="选择录音文件"
        disabled={disabled || busy} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void importFile(file);
        }} />
      {messageId && <button type="button" className="voice-key" disabled={disabled || (busy && state !== 'playing')}
        aria-label={state === 'playing' ? '停止朗读' : '朗读这封回信'} aria-pressed={state === 'playing'}
        onClick={() => state === 'playing' ? stop() : void play()}>
        {state === 'playing' ? <Square size={15} /> : <Volume2 size={15} />}
      </button>}
      {busy && state !== 'playing' && <button type="button" className="voice-key" onClick={stop}>取消</button>}
    </div>
    <p id={hintId} className="voice-caption" role="status">
      {state === 'starting' ? '正在申请麦克风权限' : state === 'recording' ? '正在录音，最长 120 秒' :
        state === 'sending' ? '正在识别并发送' : state === 'playing' ? '正在朗读' :
          insecure ? 'HTTP 页面可导入录音；麦克风需要 HTTPS。最长 120 秒。' : '点击开始，再次点击发送；最长 120 秒'}
    </p>
    {error && <p className="voice-error" role="alert">{error}</p>}
  </div>;
}
