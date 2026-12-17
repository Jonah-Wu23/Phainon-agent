import { ArrowUp, Square } from 'lucide-react';
import { useAssistantName } from '../../shared/assistant';
import type { ReactNode } from 'react';
import type { PermissionPreset } from '../../shared/protocol';
import { PermissionStamp } from './PermissionStamp';
import { VoiceControls } from './voice';
export { PERMISSIONS } from './PermissionStamp';

interface Props {
  openVoice?: () => void;
  conversationId?: string; characterName: string; draft: string; setDraft: (text: string) => void;
  permission?: PermissionPreset; connected: boolean; busy: ReadonlySet<string>; running: boolean;
  direct: boolean; queued: boolean; settingsOpen: boolean; shortcut?: 'off' | 'F8' | 'F9' | 'F10';
  choosePermission?: (preset: PermissionPreset) => void; voice?: ReactNode; mobile?: boolean;
  chooseRecipient: (direct: boolean) => void; send: () => void; cancel: () => void;
}

export function LetterComposer({ conversationId, characterName, draft, setDraft, permission, connected, busy, running,
  direct, queued, settingsOpen, shortcut, choosePermission, voice, mobile, chooseRecipient, send, cancel, openVoice }: Props) {
  const name = characterName || '白厄';
  const hasDraft = !!draft.trim();
  const canSend = !!conversationId && connected && !busy.has('send') && !busy.has('run-input') && hasDraft;
  const assistant = useAssistantName();
  const placeholder = direct ? '补充给' + assistant : conversationId ? '和' + name + '说点什么' : '打开项目后开始对话';
  const cue = direct ? '插进' + assistant + '的下一步' : queued ? '追发已排队，当前回合结束后执行' : assistant + '正在执行';
  return <form className="composer" data-running={running || undefined} data-direct={running && direct || undefined}
    data-has-draft={hasDraft || undefined} onSubmit={event => { event.preventDefault(); send(); }}>
    <div className="composer-input">
      {running && <div className="work-recipient" role="radiogroup" aria-label="说给谁" onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault(); chooseRecipient(!direct);
        const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]');
        buttons[direct ? 0 : 1]?.focus();
      }}><span>致</span><button type="button" role="radio" aria-checked={!direct} tabIndex={direct ? -1 : 0}
        onClick={() => chooseRecipient(false)}>{name}</button><span className="recipient-slash">/</span>
        <button type="button" role="radio" aria-checked={direct} tabIndex={direct ? 0 : -1}
          onClick={() => chooseRecipient(true)}>{assistant}</button></div>}
      <textarea aria-label="输入消息" placeholder={placeholder} value={draft} disabled={!conversationId || !connected}
        onChange={event => setDraft(event.target.value)} onKeyDown={event => {
          if (mobile || event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault(); send();
        }} rows={1} />
    </div>
    <div className="composer-bottom">
      {permission && <PermissionStamp permission={permission} running={running} disabled={!connected || busy.has('permission')} choose={choosePermission} />}
      {running && <small className="composer-status" role="status">{cue}</small>}
      <div className="composer-actions">
        {voice ?? (conversationId ? <VoiceControls key={conversationId} conversationId={conversationId} shortcut={shortcut} openVoice={openVoice}
          enabled={connected && !busy.has('send') && !settingsOpen} /> : null)}
        {running && <button type="button" className="button quiet cancel" disabled={!connected || busy.has('cancel')} onClick={cancel}>
          <Square size={11} />停止</button>}
        <button className="button primary letter-send" aria-label="发送" title="发送" disabled={!canSend} type="submit"><ArrowUp size={18} /></button>
      </div>
    </div>
  </form>;
}
