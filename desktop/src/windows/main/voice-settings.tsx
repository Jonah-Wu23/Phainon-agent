import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorText, onSidecarEvent, request, voiceErrorText } from '../../shared/protocol';
import type { StageRequest } from '../../shared/protocol';
import { useStageAssets } from './stage';
import type { DesktopState, StudioRole } from './settings-state';

export function VoiceSecretInput({ label, placeholder, value, shown, onChange, onToggle }: {
  label: string; placeholder: string; value: string; shown: boolean; onChange: (value: string) => void; onToggle: () => void;
}) {
  const toggleLabel = (shown ? '隐藏' : '显示') + label;
  return <div className="preferences-voice-id">
    <label>{label}<input type={shown ? 'text' : 'password'} value={value} autoComplete="new-password"
      spellCheck={false} placeholder={placeholder} onChange={event => onChange(event.target.value)} /></label>
    <button type="button" className="button quiet" aria-label={toggleLabel} title={toggleLabel} onClick={onToggle}>
      {shown ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
    </button>
  </div>;
}

export function VoicePreviewButton({ params, disabled, label, onStart }: {
  params: Required<StageRequest>; disabled?: boolean; label: string; onStart?: () => void;
}) {
  const [phase, setPhase] = useState<'idle' | 'playing' | 'stopping'>('idle');
  const current = useRef<string | undefined>(undefined);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();

  useEffect(() => {
    let active = true;
    const bound = onSidecarEvent(frame => {
      if (!active || frame.event !== 'voice.preview.state' || frame.payload.playback_id !== current.current) return;
      const { state, error } = frame.payload;
      if (state === 'playing' || state === 'synthesizing') return;
      current.current = undefined;
      setPhase('idle');
      setNotice(error ? { text: voiceErrorText(error), error: true }
        : { text: state === 'completed' ? '试听已播放。' : '已停止试听。' });
    });
    void bound.then(() => { if (active) setListening(true); }, cause => setNotice({text:errorText(cause),error:true}));
    return () => {
      active = false;
      void bound.then(unlisten => unlisten(), cause => console.error(errorText(cause)));
      if (current.current) void request('settings.voice.preview.stop', {playback_id:current.current})
        .catch(cause => console.error(voiceErrorText(cause)));
    };
  }, []);

  async function start() {
    onStart?.();
    setNotice(undefined);
    setPhase('playing');
    try {
      current.current = crypto.randomUUID();
      await request('settings.voice.preview', { ...params, playback_id: current.current });
    } catch (cause) {
      current.current = undefined;
      setNotice({ text: voiceErrorText(cause), error: true });
      setPhase('idle');
    }
  }

  async function stop() {
    if (!current.current) return;
    setPhase('stopping');
    try {
      await request('settings.voice.preview.stop', { playback_id: current.current });
    } catch (cause) {
      setNotice({ text: voiceErrorText(cause), error: true });
      setPhase(current => current === 'stopping' ? 'playing' : current);
    }
  }

  return <>
    <button type="button" className="button quiet" disabled={!listening || phase === 'stopping' || (phase === 'idle' && disabled)}
      onClick={() => { void (phase === 'idle' ? start() : stop()); }}>
      {phase === 'idle' ? notice?.error ? '重新试听' : label : phase === 'stopping' ? '正在停止试听' : '停止试听'}
    </button>
    {notice ? <p role={notice.error ? 'alert' : 'status'}>{notice.text}
      {notice.error && <button className="button quiet" type="button" onClick={() => void navigator.clipboard.writeText(notice.text)
        .catch(cause => setNotice({text: notice.text + ' · ' + errorText(cause), error:true}))}>复制诊断</button>}
    </p> : null}
  </>;
}

export function VoiceBinding({ role, desktop, active }: { role: StudioRole; desktop: DesktopState; active: boolean }) {
  const [voice, setVoice] = useState('');
  const [showVoice, setShowVoice] = useState(false);
  const [applyBoth, setApplyBoth] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const { settings: preferences, voiceEnrollment: enrollment } = desktop;
  const params = { character_id: role.id, timeline_id: role.timeline };
  const pack = useStageAssets(role.id, role.timeline, active)?.assets?.pack;
  const multiple = (pack?.timelines.length ?? 0) > 1;
  const bound = preferences?.voices_set.includes(role.id + ':' + role.timeline);
  const attempt = enrollment.state;
  const ownAttempt = attempt?.role.id === role.id && attempt.role.timeline === role.timeline;
  let feedback = notice;
  if (attempt?.phase === 'submitting') feedback = { text: '正在向百炼提交音色复刻并等待就绪，约需 10–30 秒…' };
  if (ownAttempt && attempt.phase === 'failed') feedback = { text: attempt.error, error: true };
  if (ownAttempt && attempt.phase === 'saved') feedback = {
    text: attempt.boundBoth ? '音色已复刻，并已绑定到 3.4 前与 3.4 后' : '音色已复刻，并已绑定到当前时间线。',
  };

  async function act(action: () => Promise<string>) {
    if (busy || enrollment.busy) return;
    if (ownAttempt) enrollment.clear();
    setBusy(true); setNotice(undefined);
    try { setNotice({ text: await action() }); }
    catch (cause) { setNotice({ text: errorText(cause), error: true }); }
    finally { setBusy(false); }
  }
  function bind(value: string) {
    return act(async () => {
      desktop.setSettings(await request('settings.voice.bind', { ...params, voice: value }));
      setVoice(''); setShowVoice(false);
      return value ? '角色音色已保存。' : '已恢复应用默认音色。';
    });
  }
  function enroll(source: 'bundled_character' | 'file') {
    setNotice(undefined);
    void enrollment.enroll(role, source, multiple && applyBoth);
  }
  if (preferences?.voice_provider === 'local') return null;
  return <fieldset className="preferences-fields" disabled={!active || busy || enrollment.busy || !preferences}>
    <legend>角色音色</legend>
    <p>{bound ? '已绑定专属音色。' : preferences?.default_voice_set ? '使用应用默认音色。' : '尚未绑定音色。'}</p>
    {multiple ? <label className="preferences-check"><input type="checkbox" checked={applyBoth}
      onChange={event => setApplyBoth(event.target.checked)} />同时绑定到 3.4 前与 3.4 后</label> : null}
    <div className="preferences-actions">
      {pack?.voice_reference_available ?
        <button type="button" className="button primary" onClick={() => enroll('bundled_character')}>使用内置语音样本一键复刻</button> : null}
      <button type="button" className="button quiet" onClick={() => enroll('file')}>选择本地 WAV 音频复刻</button>
    </div>
    <VoiceSecretInput label="已有音色 ID" placeholder="输入待绑定的音色 ID" value={voice} shown={showVoice}
      onChange={setVoice} onToggle={() => setShowVoice(value => !value)} />
    <div className="preferences-actions">
      <button type="button" className="button primary" disabled={!voice.trim()} onClick={() => void bind(voice)}>绑定音色</button>
      {bound ? <button type="button" className="button quiet" onClick={() => void bind('')}>恢复默认音色</button> : null}
      <VoicePreviewButton params={params} label="试听已保存的音色"
        disabled={!preferences?.voice_available || !preferences.voice_key_set || (!bound && !preferences.default_voice_set)}
        onStart={() => { if (ownAttempt) enrollment.clear(); setNotice(undefined); }} />
    </div>
    {feedback ? <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p> : null}
  </fieldset>;
}
