import { Fragment, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { CSSProperties, FormEvent, KeyboardEvent, ReactNode } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { ArrowUp, Check, ChevronDown, CircleAlert, CircuitBoard, Folder, FolderOpen, Plus, Settings2, Shield, Square, X } from 'lucide-react';
import {
  errorText, onSidecarEvent, onSidecarStatus, request, sidecarStatus,
} from '../../shared/protocol';
import type { ApprovalOutcome, ConversationRef, ModelRoute, PermissionPreset, PhainonTimeline, TimelineId, WorkspaceDiagnostic } from '../../shared/protocol';
import { DshModelPicker } from './library';
import { SettingsView } from './Settings';
import type { SettingsPageId } from './Settings';
import { useDesktopPreferences } from './settings-state';
import type { CardSummary } from './library';
import { MessageMarkdown } from './markdown';
import { ApprovalReceipt, ApprovalStrip, DiagnosticCard, Workbench, WorkLetter } from './panels';
import { Easel } from './Easel';
import { useEaselPaper } from './EaselPaper';
import { LetterDate, LetterSession, useLetterSignals } from './EaselLetters';
import { CharacterAvatar, StageStatus, useStageAssets } from './stage';
import { initialState, reducer } from './state';
import { VoiceControls } from './voice';

const TIMELINES: Record<PhainonTimeline, { title: string; era: string }> = {
  pre34: { title: '正午麦田', era: '3.4 前' },
  v36_khaslana: { title: '重逢的黎明', era: '3.4 后' },
};

const PERMISSIONS: Record<PermissionPreset, string> = {
  'read-only': '仅可查看', 'workspace-write': '工作区内修改', 'danger-full-access': '完全权限', auto: '自动审查',
};

const THEMES = { okhema_daylight: '圣城晴昼', dawncloud_night: '永夜逐火', khaslana_blaze: '炽阳破晓' } as const;
type Theme = keyof typeof THEMES;
type Confirmation = { kind: 'permission'; preset: 'auto' | 'danger-full-access' } | { kind: 'repair'; diagnostic: WorkspaceDiagnostic };
const INSPECTORS = { models: '执行模型目录' } as const;
type Inspector = keyof typeof INSPECTORS;

function projectName(path: string) {
  return path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
}

function ConfirmDialog({ title, children, close, confirm }: {
  title: string; children: ReactNode; close: () => void; confirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog className="confirm-dialog" ref={dialog} onClose={close} aria-labelledby="confirm-title">
    <div className="dialog-mark"><Shield size={22} /></div>
    <h2 id="confirm-title">{title}</h2>
    <div className="dialog-copy">{children}</div>
    <div className="dialog-actions">
      <button className="button quiet" onClick={close} autoFocus>返回</button>
      <button className="button amber" onClick={confirm}>确认</button>
    </div>
  </dialog>;
}

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [recent, setRecent] = useState<ConversationRef[]>([]);
  const [inspector, setInspector] = useState<Inspector>();
  const [modelChoice, setModelChoice] = useState<ModelRoute | null>(null);
  const [preferencesPage, setPreferencesPage] = useState<SettingsPageId>();
  const [assetsRevision, setAssetsRevision] = useState(0);
  const [sideMenu, setSideMenu] = useState<'timeline' | 'sessions'>();
  const [cardNames, setCardNames] = useState<Record<string, string>>({});
  const [detailRun, setDetailRun] = useState<{ conversationId: string; turnId: string }>();
  const [mechanicalRecipient, setMechanicalRecipient] = useState<string>();
  const [directReceipt, setDirectReceipt] = useState<{ turnId: string; text: string }>();
  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  const [repaired, setRepaired] = useState<Set<string>>(() => new Set());
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [error, setError] = useState<string>();
  const chat = useRef<HTMLDivElement>(null);
  const followChat = useRef(true);
  const paper = useEaselPaper(() => { followChat.current = true; });
  const { id: activeId, timeline: activeTimeline } = paper.shown;
  const { draft, setDraft } = paper;
  const conversation = activeId ? state.conversations[activeId] : undefined;
  const characterId = conversation?.character_id ?? 'phainon';
  const characterName = nameOf(conversation);
  const activeEra = activeTimeline === 'default' ? characterName
    : `${TIMELINES[activeTimeline].title} · ${TIMELINES[activeTimeline].era}`;
  const conversationTitle = conversation?.messages.find(message => message.role === 'user' && message.text.trim())?.text.trim().split(/\r?\n/, 1)[0]
    ?? (conversation ? '新会话' : '会话');
  const activeProjectName = conversation ? projectName(conversation.project_path) : undefined;
  const hasDraft = draft.trim().length > 0;
  const runs = Object.values(conversation?.runs ?? {});
  const activeRun = runs.find(run => run.phase === 'running');
  const openRun = detailRun?.conversationId === activeId && detailRun ? conversation?.runs[detailRun.turnId] : undefined;
  const shownRun = openRun;
  const directRun = activeRun && mechanicalRecipient === activeRun.id ? activeRun : undefined;
  const hasQueuedFollowup = !!activeRun && runs.some(run => run.phase === 'queued' && run.sourceTurnId === activeRun.id);
  const approvals = Object.values(conversation?.approvals ?? {});
  const firstApprovalId = approvals[0]?.approval_id;
  const diagnostics = Object.values(conversation?.diagnostics ?? {});
  const isConnected = state.status?.connected === true;
  const desktop = useDesktopPreferences(isConnected);
  const theme = desktop.settings?.theme || undefined;
  const preStage = useStageAssets('phainon', 'pre34', isConnected, assetsRevision);
  const postStage = useStageAssets('phainon', 'v36_khaslana', isConnected, assetsRevision);
  const customStage = useStageAssets(characterId, 'default', isConnected && activeTimeline === 'default', assetsRevision);
  const stage = activeTimeline === 'pre34' ? preStage : activeTimeline === 'v36_khaslana' ? postStage : customStage;
  const stageTheme = stage?.assets?.theme_id;
  const resolvedTheme = theme ?? (stageTheme && Object.hasOwn(THEMES, stageTheme) ? stageTheme as Theme : 'okhema_daylight');
  const characterTheme = characterId === 'phainon' || theme ? undefined : stage?.assets?.theme;
  const colors = characterTheme ? { '--custom-accent': characterTheme.accent, '--custom-gold': characterTheme.accent_2,
    '--custom-shade': characterTheme.shade } as CSSProperties : undefined;
  const paperDark = theme ? theme !== 'okhema_daylight' : characterTheme?.base === 'dark' || activeTimeline === 'v36_khaslana';
  const signals = useLetterSignals(activeId, approvals);
  const latestCharacter = conversation?.messages.filter(message => message.role === 'character').at(-1)?.message_id;
  const stream = conversation?.characterStream;
  const streamingMessage = isConnected && stream?.streamId === conversation?.event_stream_id ? stream?.messageId : undefined;

  function nameOf(row?: ConversationRef) {
    const id = row?.character_id ?? 'phainon';
    return id === 'phainon' ? '白厄' : row?.character_name ?? cardNames[id] ?? `导入角色 #${id.slice(0, 6)}`;
  }

  useEffect(() => {
    let disposed = false;
    const subscriptions = [
      onSidecarEvent(frame => { if (!disposed) { dispatch({ type: 'event', frame }); signals.capture(frame); } }),
      onSidecarStatus(status => { if (!disposed) dispatch({ type: 'status', status }); }),
    ];
    void Promise.all(subscriptions).then(() => sidecarStatus()).then(status => {
      if (disposed) return;
      dispatch({ type: 'status', status });
      if (status.connected) void request('conversation.list', {}).then(rows => {
        if (!disposed) setRecent(rows);
      }).catch(cause => { if (!disposed) setError(errorText(cause)); });
    }).catch(cause => {
      if (!disposed) dispatch({ type: 'status', status: { connected: false, error: { code: 'DESKTOP_BRIDGE', message: errorText(cause) } } });
    });
    return () => {
      disposed = true;
      for (const sub of subscriptions) void sub.then(unlisten => unlisten()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!isConnected) return;
    let disposed = false;
    void request('library.cards.list', {}).then(cards => {
      if (!disposed) setCardNames(previous => ({ ...previous, ...Object.fromEntries(cards.map(card => [card.card_id, card.name])) }));
    }, cause => { if (!disposed) setError(errorText(cause)); });
    return () => { disposed = true; };
  }, [isConnected]);

  useLayoutEffect(() => {
    const viewport = chat.current;
    if (followChat.current && viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [conversation?.messages, conversation?.runs, conversation?.approvals]);

  async function act(key: string, action: () => Promise<void>) {
    setBusy(old => new Set(old).add(key));
    setError(undefined);
    try { await action(); }
    catch (cause) { setError(errorText(cause)); }
    finally {
      setBusy(old => { const next = new Set(old); next.delete(key); return next; });
    }
  }

  async function loadHistory(conversationId: string) {
    dispatch({ type: 'history-start', conversationId });
    try {
      const frames = await request('events.list', { conversation_id: conversationId });
      dispatch({ type: 'history', conversationId, frames });
    } catch (cause) {
      dispatch({ type: 'history', conversationId, error: errorText(cause) });
    }
  }

  async function openProject(path: string, nextTimeline: TimelineId, nextCharacter: string, resume?: string) {
    const result = await request('conversation.open', {
      project_path: path, timeline_id: nextTimeline, character_id: nextCharacter, conversation_id: resume,
      model_override: resume ? undefined : modelChoice ?? undefined,
    });
    const { messages: _messages, ...chosen } = result;
    dispatch({ type: 'open', conversation: result });
    paper.select({ id: result.conversation_id, timeline: result.timeline_id });
    setSideMenu(undefined);
    setDetailRun(undefined);
    setRecent(entries => [chosen, ...entries.filter(row => row.conversation_id !== chosen.conversation_id)]);
    await loadHistory(result.conversation_id);
  }

  async function pickProject() {
    const path = await open({ directory: true, multiple: false, title: '选择 Phainon 工作区' });
    return typeof path === 'string' ? path : undefined;
  }

  function chooseProject() {
    void act('project', async () => {
      const selected = await pickProject();
      if (selected) {
        const saved = recent.find(row => row.project_path === selected && row.timeline_id === activeTimeline
          && (row.character_id ?? 'phainon') === characterId);
        await openProject(selected, activeTimeline, characterId, saved?.conversation_id);
      }
    });
  }

  function newConversation() {
    if (conversation) void act('project', () => openProject(conversation.project_path, activeTimeline, characterId));
    else chooseProject();
  }

  function switchTimeline(next: PhainonTimeline) {
    if (next === activeTimeline) return;
    if (!conversation) { paper.select({ timeline: next }); return; }
    const saved = recent.find(row => row.project_path === conversation.project_path && row.timeline_id === next
      && (row.character_id ?? 'phainon') === 'phainon');
    void act('project', () => openProject(conversation.project_path, next, 'phainon', saved?.conversation_id));
  }

  function reopen(row: ConversationRef) {
    if (row.conversation_id !== activeId) void act('project', () =>
      openProject(row.project_path, row.timeline_id, row.character_id ?? 'phainon', row.conversation_id));
  }

  function startCard(card: CardSummary) {
    void act('project', async () => {
      const path = conversation?.project_path ?? await pickProject();
      if (!path) return;
      setCardNames(names => ({ ...names, [card.card_id]: card.name }));
      setInspector(undefined);
      closePreferences();
      await openProject(path, 'default', card.card_id);
    });
  }

  function send() {
    const text = draft.trim();
    if (!activeId || !text || !isConnected || busy.has('send') || busy.has('run-input')) return;
    void act(directRun ? 'run-input' : 'send', async () => {
      if (directRun) {
        await request('execution.steer', { conversation_id: activeId, turn_id: directRun.id, text });
        setDirectReceipt({ turnId: directRun.id, text });
      } else {
        const response = await request('conversation.send', { conversation_id: activeId, text });
        if (!response.accepted) throw new Error('Sidecar 未接收这条消息。');
      }
      setDraft(current => current === draft ? '' : current);
    });
  }

  function cancel() {
    if (activeId && activeRun) void act('cancel', async () => {
      await request('execution.cancel', { conversation_id: activeId, turn_id: activeRun.id });
    });
  }

  function changePermission(preset: PermissionPreset) {
    if (!activeId || preset === conversation?.permission_preset) return;
    if (preset === 'auto' || preset === 'danger-full-access') { setConfirmation({ kind: 'permission', preset }); return; }
    applyPermission(preset);
  }

  function applyPermission(preset: PermissionPreset) {
    if (activeId) void act('permission', async () => {
      const result = await request('execution.permission', { conversation_id: activeId, preset });
      dispatch({ type: 'permission', conversationId: activeId, preset: result.preset });
    });
  }

  function resolveApproval(approvalId: string, outcome: ApprovalOutcome) {
    if (!activeId) return;
    const receipt = signals.approvalReceipt(approvalId);
    void act(approvalId, async () => {
      await request('approval.resolve', { conversation_id: activeId, approval_id: approvalId, outcome });
      if (outcome === 'allowed-once') receipt();
    });
  }

  function acceptConfirmation() {
    if (!confirmation || !activeId) return;
    setConfirmation(undefined);
    if (confirmation.kind === 'permission') { applyPermission(confirmation.preset); return; }
    const { diagnostic_id } = confirmation.diagnostic;
    void act(diagnostic_id, async () => {
      const result = await request('workspace.permission.repair', { conversation_id: activeId, diagnostic_id, confirmed: true });
      if (result.status !== 'repaired') throw new Error('工作区权限修复未完成。');
      setRepaired(old => new Set(old).add(diagnostic_id));
    });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); send(); }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); }
  }

  const boundModel = conversation?.engine_session?.model ?? conversation?.model_override;
  function openFailure() {
    const failed = runs.filter(run => run.phase === 'failed').at(-1);
    if (failed && activeId) { setInspector(undefined); setDetailRun({ conversationId: activeId, turnId: failed.id }); }
    else {
      const target = chat.current?.querySelectorAll<HTMLDetailsElement>('.letter-failure').item((conversation?.letterFailures.length ?? 0) - 1);
      if (target) { target.open = true; target.querySelector('summary')?.focus(); }
      else document.getElementById('letter-error')?.focus();
    }
  }
  function focusApproval(id: string) {
    const target = document.getElementById('letter-approval-' + id);
    target?.scrollIntoView({ block: 'nearest' });
    target?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }
  useEffect(() => {
    const onShortcut = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') { setSideMenu(undefined); setInspector(undefined); setDetailRun(undefined); }
      if (event.ctrlKey && event.key.toLowerCase() === 'k') { event.preventDefault(); setSideMenu('sessions'); }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, []);
  function workLetters(messageId?: string) {
    if (!conversation) return null;
    const matching = runs.filter(run => run.sourceMessageId === messageId
      || (!messageId && !conversation.messages.some(message => message.message_id === run.sourceMessageId)));
    return matching.length ? <section className="work-letters" aria-label="会话工作笺">
      {matching.map(run => <Fragment key={run.id}>
        <WorkLetter run={run} conversation={conversation} retryDisabled={!isConnected || !!activeRun || !!streamingMessage || busy.has(run.id)}
          retryVerdict={() => void act(run.id, async () => { await request('conversation.verdict.retry', { conversation_id: conversation.conversation_id, turn_id: run.id }); })} open={() => {
          setInspector(undefined);
          setDetailRun({ conversationId: conversation.conversation_id, turnId: run.id });
        }} />
        {directReceipt?.turnId === run.id ? <p className="steer-receipt" role="status">已补充给古代机械 · {directReceipt.text}</p> : null}
        {Object.values(conversation.approvalRecords).filter(record => record.turn_id === run.id).map(record => {
          const id = record.approval_id;
          return record.resolution ? <ApprovalReceipt key={id} record={record} />
            : conversation.approvals[id] ? <div key={id} id={'letter-approval-' + id}><ApprovalStrip approval={record}
              busy={!isConnected || busy.has(id)} choose={outcome => resolveApproval(id, outcome)} /></div> : null;
        })}
      </Fragment>)}
    </section> : null;
  }
  function failureLetters(messageId?: string) {
    return conversation?.letterFailures.filter(failure => failure.sourceId === messageId).map(failure =>
      <details className="letter-failure" key={failure.cursor}>
        <summary><CircleAlert size={14} />{failure.code ?? '对话异常'}<small>查看诊断</small></summary>
        <pre tabIndex={0}>{failure.message}</pre>
      </details>);
  }
  const recentRows = recent.map(row => {
    const preview = state.conversations[row.conversation_id]?.messages.find(message => message.role === 'user' && message.text.trim())?.text.trim().slice(0, 24);
    const name = row.timeline_id === 'default' ? nameOf(row) : TIMELINES[row.timeline_id].title;
    return <button key={row.conversation_id} aria-current={row.conversation_id === activeId ? 'page' : undefined}
      title={[row.project_path, name, preview].filter(Boolean).join(' · ')} disabled={!isConnected || busy.has('project')} onClick={() => reopen(row)}>
      <Folder size={14} /><span>{projectName(row.project_path)}<small>{name}{preview ? ' · ' + preview : ''}</small></span>
    </button>;
  });
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  function openPreferences(page: SettingsPageId = 'studio') {
    setSideMenu(undefined);
    setPreferencesPage(page);
  }
  function closePreferences() {
    setPreferencesPage(undefined);
    requestAnimationFrame(() => settingsTrigger.current?.focus());
  }
  const toggleMenu = (menu: typeof sideMenu) => setSideMenu(current => current === menu ? undefined : menu);
  const connectionError = state.status?.error?.message;
  return <div className="shell easel-shell" data-timeline={activeTimeline} data-theme={resolvedTheme} data-paper={paperDark ? 'dark' : 'light'}
    data-character-custom={characterTheme ? 'true' : undefined} data-motion={desktop.settings?.motion} style={colors}>
    <div className="letter-paper">
      <div className="easel-paper-base" aria-hidden="true" />
      <div className="easel-paper-front" aria-hidden="true" />
      <header className="topbar letter-topbar">
        <div className="letter-identity">{activeTimeline !== 'default' ? <button className="letter-name" aria-expanded={sideMenu === 'timeline'}
          onClick={() => toggleMenu('timeline')}>{activeEra}<ChevronDown size={13} /></button> : <span className="letter-name">{characterName}</span>}
          {sideMenu === 'timeline' && activeTimeline !== 'default' ? <div className="letter-menu timeline-menu">
            {(Object.keys(TIMELINES) as PhainonTimeline[]).map(id => <button key={id} aria-pressed={id === activeTimeline} disabled={busy.has('project')}
              onClick={() => { setSideMenu(undefined); switchTimeline(id); }}>{TIMELINES[id].title} · {TIMELINES[id].era}{id === activeTimeline ? <Check size={14} /> : null}</button>)}
            {approvals.length ? <p>当前对话还有 {approvals.length} 项待批准</p> : null}
          </div> : null}
        </div>
        <LetterSession project={activeProjectName} title={conversationTitle} expanded={sideMenu === 'sessions'}
          onClick={() => toggleMenu('sessions')} />
        <div className="top-actions">
          <span className={'connection ' + (isConnected ? ' connected' : '')} title={connectionError} aria-label={state.status === null ? '正在连接' : isConnected ? '已连接' : '未连接'}><i /><span>{state.status === null ? '正在连接' : isConnected ? '已连接' : '未连接'}</span></span>
          <button className="icon-button letter-models" aria-label="模型目录" aria-pressed={inspector === 'models'} onClick={() => setInspector(inspector === 'models' ? undefined : 'models')}><CircuitBoard size={16} /></button>
          <button ref={settingsTrigger} className="icon-button" aria-label="设置" aria-haspopup="dialog" onClick={() => openPreferences()}><Settings2 size={17} /></button>
        </div>
      </header>
      <main className="conversation" aria-label="对话区">
        {connectionError ? <div className="connection-error" role="alert"><CircleAlert size={16} />{connectionError}</div> : null}
        <div className="chat-scroll" ref={chat} onScroll={event => { const view = event.currentTarget; followChat.current = view.scrollHeight - view.scrollTop - view.clientHeight < 96; }}>
          {conversation && (conversation.messages.length > 0 || runs.length > 0) ? <div className="transcript" aria-label="会话记录">
            {conversation.messages.map((message, index) => {
              const streaming = !message.timestamp && message.message_id === streamingMessage;
              return <Fragment key={message.message_id}>
                <LetterDate at={message.timestamp} previous={conversation.messages[index - 1]?.timestamp} />
                <article className={`message ${message.role}`} aria-label={message.role === 'character' ? characterName : '你'} data-streaming={streaming || undefined}>
                  {message.role === 'character' ? <CharacterAvatar assets={stage?.assets} embodiment={message.embodiment}
                    messageId={message.message_id} streaming={streaming} latest={message.message_id === latestCharacter}
                    speaking={signals.speaking === message.message_id} /> : null}
                  <MessageMarkdown text={message.text} />
                </article>
                {workLetters(message.message_id)}
                {failureLetters(message.message_id)}
              </Fragment>;
            })}
            {workLetters()}
            {failureLetters()}
          </div> : !conversation ? <section className="letter-start">
            {recent.length ? <><h2>最近会话</h2><div className="recent-list">{recentRows}</div></> : null}
            <button className="button quiet" disabled={!isConnected || busy.has('project')} onClick={chooseProject}><FolderOpen size={16} />打开项目</button>
          </section> : null}
        </div>

        <div className="composer-area">
          {stage?.error ? <div className="inline-error" role="alert">舞台素材：{stage.error}</div> : null}
          {signals.fontErrors.map(failure => <div className="inline-error" role="alert" key={failure.family + failure.weight}>字体加载失败：{failure.family} · {failure.weight}</div>)}
          {diagnostics.map(diagnostic => {
            const phase = conversation?.runs[diagnostic.turn_id]?.phase;
            const eligible = isConnected && conversation?.permission_preset === 'workspace-write'
              && (phase === 'completed' || phase === 'failed' || phase === 'cancelled');
            return <DiagnosticCard key={diagnostic.diagnostic_id} diagnostic={diagnostic}
              repaired={repaired.has(diagnostic.diagnostic_id)} busy={busy.has(diagnostic.diagnostic_id)} eligible={eligible}
              confirm={() => setConfirmation({ kind: 'repair', diagnostic })} />;
          })}
          {error ? <div className="inline-error" role="alert" id="letter-error" tabIndex={-1}><CircleAlert size={15} />{error}</div> : null}
          {conversation?.historyError ? <div className="inline-error" role="alert">
            <span>工作记录读取失败：{conversation.historyError}</span>
            <button type="button" className="button quiet" disabled={!isConnected || !!conversation.pendingHistory}
              onClick={() => void loadHistory(conversation.conversation_id)}>重试</button>
          </div> : null}
          {conversation?.followupError ? <div className="inline-error" role="alert"><CircleAlert size={15} />追发失败：{conversation.followupError}</div> : null}
          {conversation ? <StageStatus key={conversation.conversation_id} conversation={conversation} connected={isConnected} assets={stage?.assets}
            pendingApprovalId={approvals.at(0)?.approval_id} approvalAccepted={signals.accepted} onFocusApproval={focusApproval}
            unresolvedPermissionDiagnostic={diagnostics.some(item => !repaired.has(item.diagnostic_id))}
            onOpenError={openFailure} connectionError={connectionError} /> : null}
          <form className="composer" data-running={!!activeRun || undefined} data-has-draft={hasDraft || undefined} onSubmit={onSubmit}>
            {conversation ? <label className="permission-picker"><Shield size={13} aria-hidden="true" />
              <span aria-hidden="true">{PERMISSIONS[conversation.permission_preset]}</span><ChevronDown size={12} aria-hidden="true" />
              <select aria-label="执行权限" value={conversation.permission_preset}
              disabled={!isConnected || !!activeRun || busy.has('permission')} onChange={event => changePermission(event.target.value as PermissionPreset)}>
              {Object.entries(PERMISSIONS).map(([id, label]) => <option key={id} value={id}>{id === 'auto' ? `${label} · EXP` : label}</option>)}
            </select></label> : null}
            {activeRun ? <fieldset className="work-recipient" aria-label="补充对象">
              <label><input type="radio" name="work-recipient" checked={!directRun} onChange={() => setMechanicalRecipient(undefined)} />说给{characterName}</label>
              <label><input type="radio" name="work-recipient" checked={!!directRun} onChange={() => setMechanicalRecipient(activeRun.id)} />直接补充给古代机械</label>
            </fieldset> : null}
            <textarea aria-label="输入消息" placeholder={directRun ? '补充给古代机械' : conversation ? `和${characterName}说点什么` : '打开项目后开始对话'}
              value={draft} disabled={!conversation || !isConnected} onChange={event => setDraft(event.target.value)} onKeyDown={onKey} rows={1} />
            <div className="composer-bottom">
              <small role="status">{conversation?.followup?.state === 'queued' || hasQueuedFollowup ? '追发已排队，当前回合结束后执行'
                : activeRun ? '古代机械正在执行' : 'Enter 发送 · Shift + Enter 换行'}</small>
              <div className="composer-actions">
                {activeId ? <VoiceControls key={activeId} conversationId={activeId}
                  shortcut={desktop.settings?.ptt_key} enabled={isConnected && !busy.has('send') && !preferencesPage} /> : null}
                {activeRun ? <button type="button" className="button quiet cancel" disabled={!isConnected || busy.has('cancel')} onClick={cancel}><Square size={13} />停止</button> : null}<button className="button primary letter-send" aria-label="发送" title="发送" disabled={!hasDraft || !conversation || !isConnected || busy.has('send') || busy.has('run-input')} type="submit"><ArrowUp size={18} /></button>
              </div>
            </div>
          </form>
        </div>
      </main>
    </div>
    <Easel timeline={paper.target.timeline} assets={stage?.assets} onBrush={paper.sweep} onPaperTimeline={paper.settle}
      galleryKey={desktop.galleryKey} motion={desktop.settings?.motion} settingsOpen={!!preferencesPage} onOpenSettings={() => openPreferences('studio')}
      workshop={{ session: activeId, project: activeProjectName, pixel: conversation?.pixel, connected: isConnected, speaking: signals.speaking,
        approval: firstApprovalId ? () => focusApproval(firstApprovalId) : undefined }}
      workshopHidden={!!(shownRun || inspector || preferencesPage || desktop.settings?.power_saver)}
      paused={!!(draft || activeRun || approvals.length || shownRun || inspector || preferencesPage || desktop.settings?.power_saver)} />
    {sideMenu === 'sessions' ? <>
      <button className="session-backdrop" tabIndex={-1} aria-label="关闭会话抽屉" onClick={() => setSideMenu(undefined)} />
      <nav className="sidebar session-drawer" aria-label="本地会话">
        <div className="sidebar-heading"><strong>本地会话</strong><button className="icon-button" aria-label="关闭会话抽屉" autoFocus onClick={() => setSideMenu(undefined)}><X size={18} /></button></div>
        <div className="recent-list">{recentRows}</div>
        <div className="sidebar-tools">
          <button onClick={newConversation} disabled={!isConnected || busy.has('project')}><Plus size={16} />新建会话</button>
          <button onClick={chooseProject} disabled={!isConnected || busy.has('project')}><FolderOpen size={16} />打开项目</button>
        </div>
      </nav>
    </> : null}
    <div className="easel-details">
      {inspector ? <aside className="inspector" aria-label={INSPECTORS[inspector]}>
        <div className="inspector-heading"><strong>{INSPECTORS[inspector]}</strong>
          <button className="icon-button" aria-label="关闭资料面板" onClick={() => setInspector(undefined)}><X size={17} /></button></div>
        <div className="inspector-content">{conversation ? <p className="model-scope">会话累计用量：{conversation.sessionTokens.toLocaleString()} Token</p> : null}
            {boundModel ? <p className="bound-model">当前会话：{boundModel.provider} / {boundModel.model}</p> : null}
            <p className="model-scope">用于下次新建会话。</p>
            <DshModelPicker request={request} value={modelChoice} onChange={setModelChoice} locked={false} onError={setError} /></div>
      </aside> : shownRun && conversation ? <Workbench key={shownRun.id} conversation={conversation} run={shownRun}
        close={openRun ? () => setDetailRun(undefined) : undefined} /> : null}
    </div>

    {preferencesPage ? <SettingsView firstPage={preferencesPage} timeline={activeTimeline} characterId={characterId}
      connected={isConnected} connectionError={connectionError} desktop={desktop} close={closePreferences}
      canStart={isConnected && !busy.has('project')} onCard={startCard} onTimeline={timeline => { closePreferences(); switchTimeline(timeline); }}
      onAssets={() => setAssetsRevision(revision => revision + 1)} onConnections={() => setModelChoice(null)} /> : null}
    {confirmation ? <ConfirmDialog title={confirmation.kind === 'repair' ? '修复工作区权限' : PERMISSIONS[confirmation.preset]}
      close={() => setConfirmation(undefined)} confirm={acceptConfirmation}>
      {confirmation.kind === 'repair' ? <><p>确认后，当前 Windows 账户将获得下列目录及其继承权限的文件和子目录的完全控制权。随后仅重试此前失败的那一次工具调用。</p><code>{confirmation.diagnostic.project_path}</code></>
        : confirmation.preset === 'auto' ? <p>实验模式：DSH 会逐项审查工具调用，通过的操作将在完整访问权限下执行，需要人工裁决的操作会显示审批条。</p>
        : <p>DSH 工具将拥有完整文件访问权限。请确认这个会话需要这档权限。</p>}
    </ConfirmDialog> : null}
  </div>;
}
