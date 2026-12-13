import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { AudioLines, Mic, Square, Volume2, VolumeX } from 'lucide-react';
import { errorText, onSidecarEvent, request, voiceErrorText } from '../../shared/protocol';
import type { DesktopPreferences, VoiceInputState, VoicePlaybackState } from '../../shared/protocol';
import './voice.css';

type Props = { conversationId: string; enabled: boolean; shortcut?: DesktopPreferences['ptt_key']; openVoice?: () => void };
type Hold = { key: string | number; start: Promise<unknown> };
type Toggle = 'vad' | 'tts';

const INPUT_LABEL: Record<VoiceInputState, string> = {
  idle: '', recording: '正在录音，松开发送', transcribing: '正在识别', listening: '正在聆听',
  speech_started: '正在识别语音', speech_ended: '正在整理转写',
};

export function VoiceControls({ conversationId, enabled, shortcut, openVoice }: Props) {
  const messageId = useRef('');
  const [input, setInput] = useState<VoiceInputState>('idle');
  const [playback, setPlayback] = useState<VoicePlaybackState>('idle');
  const [heard, setHeard] = useState('');
  const [error, setError] = useState('');
  const [playbackError, setPlaybackError] = useState('');
  const [held, setHeld] = useState(false);
  const [settling, setSettling] = useState(false);
  const [switches, setSwitches] = useState({ vad: false, tts: false });
  const [switching, setSwitching] = useState<Toggle | null>(null);
  const hold = useRef<Hold | null>(null);
  const current = useRef({ vad: false, tts: false });

  useEffect(() => {
    const params = { conversation_id: conversationId };
    let active = true;
    const onBlur = () => {
      const press = hold.current;
      if (!press) return;
      hold.current = null;
      setHeld(false);
      setSettling(true);
      void press.start.then(() => request('voice.ptt.cancel', params)).catch(cause => {
        if (active) setError(errorText(cause));
      }).finally(() => { if (active) setSettling(false); });
    };
    window.addEventListener('blur', onBlur);
    const bound = onSidecarEvent(frame => {
      if (!active || frame.payload.conversation_id !== conversationId) return;
      switch (frame.event) {
        case 'voice.input.state':
          setInput(frame.payload.state);
          if (frame.payload.state === 'idle') {
            current.current.vad = false;
            setSwitches(old => ({ ...old, vad: false }));
            setHeard('');
          }
          break;
        case 'voice.asr.partial':
          setHeard(frame.payload.text);
          break;
        case 'voice.asr.final':
          setHeard('');
          break;
        case 'voice.playback.state':
          messageId.current = frame.payload.message_id;
          setPlayback(frame.payload.state);
          if (frame.payload.state === 'synthesizing') setPlaybackError('');
          break;
        case 'voice.failed':
          if (frame.payload.phase === 'playback') setPlaybackError(voiceErrorText(frame.payload));
          else setError(errorText(frame.payload));
          break;
      }
    });
    void bound.catch(cause => { if (active) setError(errorText(cause)); });
    return () => {
      active = false;
      window.removeEventListener('blur', onBlur);
      void bound.then(unlisten => unlisten()).catch(() => {});
      const press = hold.current;
      hold.current = null;
      if (press) void press.start.then(() => request('voice.ptt.cancel', params)).catch(() => {});
      if (current.current.vad) void request('voice.vad.stop', params).catch(() => {});
      if (current.current.tts) void request('voice.tts.set', { ...params, enabled: false }).catch(() => {});
    };
  }, [conversationId]);

  function begin(key: Hold['key']) {
    if (!enabled || hold.current || settling || switching) return;
    setError('');
    setHeard('');
    const start = request('voice.ptt.start', { conversation_id: conversationId });
    const press = { key, start };
    hold.current = press;
    setHeld(true);
    void start.catch(cause => {
      if (hold.current === press) {
        hold.current = null;
        setHeld(false);
        setError(errorText(cause));
      }
    });
  }

  function end(key: Hold['key'], submit: boolean) {
    const press = hold.current;
    if (!press || press.key !== key) return;
    hold.current = null;
    setHeld(false);
    setSettling(true);
    const params = { conversation_id: conversationId };
    void (async () => {
      try {
        await press.start;
        if (submit) await request('voice.ptt.stop', params);
        else await request('voice.ptt.cancel', params);
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setSettling(false);
      }
    })();
  }

  function pointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isTrusted || event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    begin(event.pointerId);
  }

  function keyboard(event: KeyboardEvent<HTMLButtonElement>, down: boolean) {
    if (!event.isTrusted || (event.key !== ' ' && event.key !== 'Enter')) return;
    event.preventDefault();
    if (down) {
      if (!event.repeat) begin(event.key);
    } else end(event.key, true);
  }

  useEffect(() => {
    if (!shortcut || shortcut === 'off') return;
    const down = (event: globalThis.KeyboardEvent) => {
      if (!enabled || !event.isTrusted || event.repeat || event.key !== shortcut
          || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
      event.preventDefault();
      begin(shortcut);
    };
    const up = (event: globalThis.KeyboardEvent) => {
      if (!event.isTrusted || event.key !== shortcut || hold.current?.key !== shortcut) return;
      event.preventDefault();
      end(shortcut, enabled);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [shortcut, enabled, settling, switching, conversationId]);

  async function toggle(which: Toggle) {
    if (switching) return;
    const enabled = !current.current[which];
    const params = { conversation_id: conversationId };
    setSwitching(which);
    setError('');
    try {
      if (which === 'tts') {
        await request('voice.tts.set', { ...params, enabled });
      } else if (enabled) {
        // 接收事件可能早于 RPC 回执；故障事件可把刚请求的状态恢复为关闭。
        current.current.vad = true;
        await request('voice.vad.start', params);
      } else {
        await request('voice.vad.stop', params);
      }
      if (which === 'tts' || !enabled) current.current[which] = enabled;
      const next = current.current[which];
      setSwitches(old => ({ ...old, [which]: next }));
    } catch (cause) {
      if (which === 'vad' && enabled) current.current.vad = false;
      setError(errorText(cause));
    } finally {
      setSwitching(null);
    }
  }

  async function stopPlayback() {
    try {
      await request('voice.playback.stop', { conversation_id: conversationId });
    } catch (cause) {
      setPlaybackError(voiceErrorText(cause));
    }
  }

  const label = INPUT_LABEL[input] || (playback === 'synthesizing' ? '正在准备对白' : playback === 'playing' ? '白厄正在说话' : '');
  return <div className="voice-controls">
    <div className="voice-keys" role="group" aria-label="语音控制">
      <button type="button" className="voice-key voice-ptt" aria-label="按住说话，松开发送"
        aria-pressed={held} aria-keyshortcuts={shortcut === 'off' ? undefined : shortcut} title={shortcut && shortcut !== 'off' ? '按住说话 · ' + shortcut : '按住说话，松开发送'} disabled={(!enabled && !held) || settling || switching !== null}
        onPointerDown={pointerDown} onPointerUp={event => end(event.pointerId, true)}
        onPointerCancel={event => end(event.pointerId, false)} onLostPointerCapture={event => end(event.pointerId, false)}
        onKeyDown={event => keyboard(event, true)} onKeyUp={event => keyboard(event, false)}
        onBlur={() => { if (hold.current) end(hold.current.key, false); }}>
        <Mic size={15} aria-hidden="true" />
      </button>
      <button type="button" className="voice-key" aria-label="自动聆听" aria-pressed={switches.vad}
        title="自动聆听" disabled={(!enabled && !switches.vad) || held || settling || switching !== null}
        onClick={() => { void toggle('vad'); }}><AudioLines size={15} aria-hidden="true" /></button>
      <button type="button" className="voice-key" aria-label="朗读白厄对白" aria-pressed={switches.tts}
        title="朗读白厄对白" disabled={switching !== null} onClick={() => { void toggle('tts'); }}>
        {switches.tts ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}
      </button>
      {playback !== 'idle' && <button type="button" className="voice-key" aria-label="停止本次朗读"
        title="停止本次朗读" onClick={() => { void stopPlayback(); }}>
        <Square size={15} aria-hidden="true" />
      </button>}
    </div>
    {error || playbackError ? <p className="voice-error" role="alert">{error || playbackError}
      {!error && playbackError && playback === 'idle' && <button type="button" onClick={() => {
        void request('voice.playback.retry', { conversation_id: conversationId, message_id: messageId.current })
          .catch(cause => setPlaybackError(voiceErrorText(cause)));
      }}>重新朗读</button>}
      {openVoice && <button type="button" onClick={openVoice}>检查语音设置</button>}
      <button type="button" onClick={() => void navigator.clipboard.writeText(error || playbackError).catch(cause => setError(errorText(cause)))}>复制诊断</button>
    </p>
      : <span className="voice-caption" role="status">{heard || label}</span>}
  </div>;
}
