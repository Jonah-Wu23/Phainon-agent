import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { errorText, request, voiceErrorText } from '../../shared/protocol';
import type { StageRequest } from '../../shared/protocol';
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
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();

  async function start() {
    onStart?.();
    setNotice(undefined);
    setPhase('playing');
    try {
      const { played } = await request('settings.voice.preview', params);
      setNotice({ text: played ? '试听已播放。' : '已停止试听。' });
    } catch (cause) {
      setNotice({ text: voiceErrorText(cause), error: true });
    } finally {
      setPhase('idle');
    }
  }

  async function stop() {
    setPhase('stopping');
    try {
      await request('settings.voice.preview.stop', {});
    } catch (cause) {
      setNotice({ text: voiceErrorText(cause), error: true });
      setPhase(current => current === 'stopping' ? 'playing' : current);
    }
  }

  return <>
    <button type="button" className="button quiet" disabled={phase === 'stopping' || (phase === 'idle' && disabled)}
      onClick={() => { void (phase === 'idle' ? start() : stop()); }}>
      {phase === 'idle' ? label : phase === 'stopping' ? '正在停止试听' : '停止试听'}
    </button>
    {notice ? <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null}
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
  const phainon = role.id === 'phainon';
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
  function enroll(source: 'bundled_phainon' | 'file') {
    setNotice(undefined);
    void enrollment.enroll(role, source, phainon && applyBoth);
  }
  if (preferences?.voice_provider === 'local') return null;
  return <fieldset className="preferences-fields" disabled={!active || busy || enrollment.busy || !preferences}>
    <legend>角色音色</legend>
    <p>{bound ? '已绑定专属音色。' : preferences?.default_voice_set ? '使用应用默认音色。' : '尚未绑定音色。'}</p>
    {phainon ? <label className="preferences-check"><input type="checkbox" checked={applyBoth}
      onChange={event => setApplyBoth(event.target.checked)} />同时绑定到 3.4 前与 3.4 后</label> : null}
    <div className="preferences-actions">
      {phainon && preferences?.bundled_phainon_voice_available ?
        <button type="button" className="button primary" onClick={() => enroll('bundled_phainon')}>使用内置白厄样本一键复刻</button> : null}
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
