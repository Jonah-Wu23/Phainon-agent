import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Ellipsis, Smartphone } from 'lucide-react';
import type { ApprovalOutcome } from '../shared/protocol';
import { LetterTranscript } from '../windows/main/LetterTranscript';
import { LetterComposer } from '../windows/main/LetterComposer';
import { Workbench } from '../windows/main/panels';
import { MobileAvatar, MobilePet, MobileStage } from './MobileStage';
import { sendRemote, useRemoteLink } from './remote-link';
import { RemoteVoice } from './remote-voice';
import '../shared/fonts.css';
import '../windows/main/styles.css';
import '../windows/main/avatar.css';
import '../windows/main/voice.css';
import './mobile.css';
import { AssistantName } from '../shared/assistant';
import { usePaperMode } from '../shared/theme';
import type { CSSProperties } from 'react';

const TITLES: Record<string, string> = { pre34: '哀丽秘榭', v36_khaslana: '重逢的黎明' };
const LINK_LABELS = { connecting: '正在连接电脑', pairing: '等待配对', ready: '电脑已连接', offline: '连接已断开' } as const;
const INITIAL_CODE = new URLSearchParams(window.location.hash.slice(1)).get('code') ?? '';
if (window.location.hash) history.replaceState(null, '', location.pathname + location.search);

function Pairing({ pair, busy, failure }: { pair: (code: string, name: string) => void; busy: boolean; failure?: string }) {
  const [code, setCode] = useState(INITIAL_CODE);
  const [name, setName] = useState('');
  return <main className="mobile-pairing">
    <div className="mobile-pairing-title"><Smartphone size={19} aria-hidden="true" /><span>远程信笺</span></div>
    <h1>把信笺带在身边</h1>
    <p>在电脑的「设置 → 远程」生成配对码。配对后，这里会显示电脑当前打开的信笺。</p>
    <form onSubmit={event => { event.preventDefault(); pair(code.trim(), name.trim()); }}>
      <label>设备名称<input value={name} autoComplete="off" required maxLength={48} placeholder="例如：我的手机" onChange={event => setName(event.target.value)} /></label>
      <label>六位配对码<input value={code} inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6}
        onChange={event => setCode(event.target.value)} /></label>
      <button type="submit" className="button primary" disabled={busy}>连接电脑</button>
    </form>
    {failure && <p role="alert" className="connection-error">{failure}</p>}
  </main>;
}

function App() {
  const link = useRemoteLink();
  const conversation = link.conversation;
  const id = conversation?.conversation_id;
  const ready = link.status === 'ready';
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(new Set<string>());
  const [draft, setDraft] = useState('');
  const [direct, setDirect] = useState(false);
  const [receipt, setReceipt] = useState<{ turnId: string; text: string }>();
  const [showRun, setShowRun] = useState<string>();
  const chat = useRef<HTMLDivElement>(null);
  const followChat = useRef(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const activity = Object.values(conversation?.runs ?? {}).filter(run => run.phase === 'running').at(-1);
  const detail = showRun ? conversation?.runs[showRun] : undefined;
  const latest = conversation?.messages.filter(message => message.role === 'character' && message.timestamp).at(-1);
  const timeline = conversation?.timeline_id ?? 'pre34';
  const presets = conversation?.theme_tokens?.stage;
  const paper = usePaperMode(conversation?.character_id, presets?.initial);
  const dark = conversation?.theme_tokens?.dark ? paper.dark : timeline === 'v36_khaslana';

  useLayoutEffect(() => {
    if (followChat.current && chat.current) chat.current.scrollTop = chat.current.scrollHeight;
  }, [conversation?.messages, conversation?.runs, conversation?.approvals]);
  useLayoutEffect(() => {
    if (detail && dialog.current && !dialog.current.open) dialog.current.showModal();
    if (!detail && dialog.current?.open) dialog.current.close();
  }, [detail]);
  useLayoutEffect(() => {
    setShowRun(undefined); setReceipt(undefined); setDirect(false); setDraft('');
    followChat.current = true;
  }, [id]);

  async function act(key: string, action: () => Promise<void>) {
    setBusy(previous => new Set(previous).add(key)); setFailure(undefined);
    try { await action(); }
    catch (cause) { setFailure(cause instanceof Error ? cause.message : String(cause)); }
    finally {
      setBusy(previous => { const next = new Set(previous); next.delete(key); return next; });
    }
  }

  async function post(path: string, payload: object) {
    await sendRemote('/remote/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation_id: id, ...payload }),
    });
  }

  function send() {
    const text = draft.trim();
    if (!id || !ready || !text || busy.has('send')) return;
    void act('send', async () => {
      if (activity && direct) {
        await post('action/steer', { turn_id: activity.id, text });
        setReceipt({ turnId: activity.id, text }); setDirect(false);
      } else await post('message', { text });
      followChat.current = true;
      setDraft(current => current.trim() === text ? '' : current);
    });
  }

  function resolveApproval(approvalId: string, outcome: ApprovalOutcome) {
    void act(approvalId, () => post('action/approve', { approval_id: approvalId, outcome }));
  }

  function focusApproval(approvalId: string) {
    const letter = document.getElementById('letter-approval-' + approvalId);
    letter?.scrollIntoView({ block: 'center' });
    letter?.querySelector('button')?.focus({ preventScroll: true });
  }

  return <AssistantName.Provider value={conversation?.assistant_name ?? '古代机械'}>
    <div className="shell easel-shell remote-shell" data-timeline={timeline} data-paper={dark ? 'dark' : 'light'}
      data-skin={conversation?.theme_skin} style={conversation?.theme_tokens?.[dark ? 'dark' : 'light'] as CSSProperties}>
    <MobileStage conversationId={id} artwork={link.artwork} onError={setFailure} />
    <div className="letter-paper">
      <header className="letter-topbar">
        <span className="letter-name">{TITLES[timeline] ?? conversation?.character_name}</span>
        <span className="mobile-letter-title">{presets?.[dark ? 'dark' : 'light'].label ?? '画架信笺'}</span>
        <div className="mobile-top-end">
          <span className={ready ? 'connection connected' : 'connection'} title={LINK_LABELS[link.status]}><i />
            <span className="mobile-visually-hidden">{LINK_LABELS[link.status]}</span>
          </span>
          <details className="mobile-menu"><summary aria-label="信笺菜单"><Ellipsis size={20} /></summary>
            <div className="letter-menu">
              <p>{LINK_LABELS[link.status]}</p>
              {presets && (['light', 'dark'] as const).map(mode =>
                <button key={mode} type="button" aria-pressed={dark === (mode === 'dark')}
                  onClick={() => paper.choose(mode)}>{presets[mode].label}</button>)}
              <button type="button" onClick={() => link.reconnect()}>重新连接</button>
            </div>
          </details>
        </div>
      </header>
      {link.status === 'pairing' ? <Pairing failure={failure ?? link.error} busy={busy.has('pair')}
        pair={(code, name) => void act('pair', () => link.pair(code, name))} /> : conversation ? <>
        <LetterTranscript chat={chat} followChat={followChat} conversation={conversation} characterName={conversation?.character_name ?? '白厄'}
          renderAvatar={message => <MobileAvatar message={message} conversation={conversation} />}
          connected={ready} busy={busy} recentRows={[]} chooseProject={() => undefined} openRun={setShowRun}
          directReceipt={receipt} resolveApproval={resolveApproval} />
        {(failure ?? link.error) && <p role="alert" className="connection-error mobile-connection-error">{failure ?? link.error}</p>}
        <div className="composer-area">
          <MobilePet conversation={conversation} connected={ready} onApproval={focusApproval} onError={setFailure} />
          <LetterComposer key={id} conversationId={id} characterName={conversation.character_name || '白厄'} draft={draft} setDraft={setDraft}
            permission={conversation.permission_preset} connected={ready} busy={busy} running={!!activity}
            direct={!!activity && direct} queued={false} settingsOpen={false} mobile
            voice={<RemoteVoice key={id} conversationId={conversation.conversation_id} messageId={latest?.message_id}
              disabled={!ready} onError={setFailure} />}
            chooseRecipient={setDirect} send={send}
            cancel={() => { if (activity) void act('cancel', () => post('action/cancel', { turn_id: activity.id })); }} />
        </div>
      </> : <main className="mobile-pairing mobile-waiting">
        <h1>{LINK_LABELS[link.status]}</h1>
        <p>{ready ? '在电脑打开要继续的会话，信笺会在这里出现。' : link.error ?? '正在读取电脑上的信笺。'}</p>
        {link.status === 'offline' && <button className="button quiet" type="button" onClick={link.reconnect}>重新连接</button>}
      </main>}
    </div>
    <dialog className="mobile-workbench" ref={dialog} onClose={() => setShowRun(undefined)} onClick={event => {
      if (event.target === event.currentTarget) setShowRun(undefined);
    }}>
      {conversation && detail && <Workbench conversation={conversation} run={detail} close={() => setShowRun(undefined)} />}
    </dialog>
  </div></AssistantName.Provider>;
}

createRoot(document.getElementById('root')!).render(<App />);
