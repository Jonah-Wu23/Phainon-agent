import { ArrowUp, ChevronDown, Shield, Square } from 'lucide-react';
import type { ReactNode } from 'react';
import type { PermissionPreset } from '../../shared/protocol';
import { VoiceControls } from './voice';

export const PERMISSIONS: Record<PermissionPreset, string> = {
  'read-only': '仅可查看',
  'workspace-write': '工作区内修改',
  'danger-full-access': '完全权限',
  auto: '自动审查',
};

interface Props {
  conversationId?: string;
  characterName: string;
  draft: string;
  setDraft: (text: string) => void;
  permission?: PermissionPreset;
  connected: boolean;
  busy: ReadonlySet<string>;
  running: boolean;
  direct: boolean;
  queued: boolean;
  settingsOpen: boolean;
  shortcut?: 'off' | 'F8' | 'F9' | 'F10';
  choosePermission?: (preset: PermissionPreset) => void;
  voice?: ReactNode;
  mobile?: boolean;
  chooseRecipient: (direct: boolean) => void;
  send: () => void;
  cancel: () => void;
}

export function LetterComposer({
  conversationId, characterName, draft, setDraft, permission, connected, busy, running,
  direct, queued, settingsOpen, shortcut, choosePermission, voice, mobile, chooseRecipient, send, cancel,
}: Props) {
  const hasDraft = !!draft.trim();
  const canSend = !!conversationId && connected && !busy.has('send') && !busy.has('run-input') && hasDraft;
  const placeholder = direct ? '补充给古代机械' : conversationId ? '和' + characterName + '说点什么' : '打开项目后开始对话';
  const cue = queued ? '追发已排队，当前回合结束后执行' : running ? '古代机械正在执行' : mobile ? '' : 'Enter 发送 · Shift + Enter 换行';

  return (
    <form className="composer" data-running={running || undefined} data-has-draft={hasDraft || undefined} onSubmit={event => {
      event.preventDefault();
      send();
    }}>
      {permission ? (
        <label className="permission-picker">
          <Shield size={13} aria-hidden="true" />
          <span aria-hidden="true">{PERMISSIONS[permission]}</span>
          {choosePermission && <><ChevronDown size={12} aria-hidden="true" />
          <select
            aria-label="执行权限"
            value={permission}
            disabled={!connected || running || busy.has('permission')}
            onChange={event => choosePermission(event.target.value as PermissionPreset)}
          >
            {Object.entries(PERMISSIONS).map(([id, label]) => (
              <option key={id} value={id}>{id === 'auto' ? label + ' · EXP' : label}</option>
            ))}
          </select></>}
        </label>
      ) : null}
      {running ? (
        <fieldset className="work-recipient" aria-label="补充对象">
          <label>
            <input type="radio" name="work-recipient" checked={!direct} onChange={() => chooseRecipient(false)} />
            说给{characterName}
          </label>
          <label>
            <input type="radio" name="work-recipient" checked={direct} onChange={() => chooseRecipient(true)} />
            直接补充给古代机械
          </label>
        </fieldset>
      ) : null}
      <textarea
        aria-label="输入消息"
        placeholder={placeholder}
        value={draft}
        disabled={!conversationId || !connected}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (mobile || event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          send();
        }}
        rows={1}
      />
      <div className="composer-bottom">
        <small role="status">{cue}</small>
        <div className="composer-actions">
          {voice ?? (conversationId ? (
            <VoiceControls key={conversationId} conversationId={conversationId} shortcut={shortcut}
              enabled={connected && !busy.has('send') && !settingsOpen} />
          ) : null)}
          {running ? (
            <button type="button" className="button quiet cancel" disabled={!connected || busy.has('cancel')} onClick={cancel}>
              <Square size={13} />停止
            </button>
          ) : null}
          <button className="button primary letter-send" aria-label="发送" title="发送" disabled={!canSend} type="submit">
            <ArrowUp size={18} />
          </button>
        </div>
      </div>
    </form>
  );
}
