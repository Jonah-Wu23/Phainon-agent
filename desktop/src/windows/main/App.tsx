import { useEffect, useReducer, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { ArrowUpRight, BookOpen, CircleAlert, CircuitBoard, CornerDownRight, Folder, FolderOpen, MessageCircle, Plus, Send, Shield, Square, Swords, X } from 'lucide-react';
import {
  errorText, onSidecarEvent, onSidecarStatus, request, sidecarStatus,
} from '../../shared/protocol';
import type { ApprovalOutcome, ConversationRef, Mode, ModelRoute, PermissionPreset, TimelineId, WorkspaceDiagnostic } from '../../shared/protocol';
import { CharacterLibraryPanel, DshModelPicker } from './library';
import { MessageMarkdown } from './markdown';
import { ApprovalStrip, Crest, DiagnosticCard, Workbench } from './panels';
import { initialState, reducer } from './state';
import { VoiceControls } from './voice';

const TIMELINES: Record<TimelineId, { title: string; era: string }> = {
  pre34: { title: '逐火少年', era: '3.4 前' },
  v36_khaslana: { title: '负世破晓', era: '3.6' },
};

const PERMISSIONS: Record<PermissionPreset, string> = {
  'read-only': '只读', 'workspace-write': '工作区可写', 'danger-full-access': '完全访问', auto: '自动审查 · EXP',
};

const THEMES = { okhema_daylight: '圣城晴昼', dawncloud_night: '永夜逐火', khaslana_blaze: '炽阳破晓' } as const;
type Theme = keyof typeof THEMES;
type Confirmation = { kind: 'permission'; preset: 'auto' | 'danger-full-access' } | { kind: 'repair'; diagnostic: WorkspaceDiagnostic };
type Inspector = 'library' | 'models';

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
  const [activeId, setActiveId] = useState<string>();
  const [timeline, setTimeline] = useState<TimelineId>('pre34');
  const [mode, setMode] = useState<Mode>('chat');
  const [theme, setTheme] = useState<Theme>('okhema_daylight');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  const [repaired, setRepaired] = useState<Set<string>>(() => new Set());
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [error, setError] = useState<string>();
  const chat = useRef<HTMLDivElement>(null);
  const followChat = useRef(true);
  const conversation = activeId ? state.conversations[activeId] : undefined;
  const activeTimeline = conversation?.timeline_id ?? timeline;
  const runs = Object.values(conversation?.runs ?? {});
  const activeRun = runs.find(run => run.phase === 'running');
  const approvals = Object.values(conversation?.approvals ?? {});
  const diagnostics = Object.values(conversation?.diagnostics ?? {});
  const isConnected = state.status?.connected === true;

  useEffect(() => {
    let disposed = false;
    const subscriptions = [
      onSidecarEvent(frame => { if (!disposed) dispatch({ type: 'event', frame }); }),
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
    const viewport = chat.current;
    if (followChat.current && viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [conversation?.messages]);

  async function act(key: string, action: () => Promise<void>) {
    setBusy(old => new Set(old).add(key));
    setError(undefined);
    try { await action(); }
    catch (cause) { setError(errorText(cause)); }
    finally {
      setBusy(old => { const next = new Set(old); next.delete(key); return next; });
    }
  }

  async function openProject(path: string, nextTimeline: TimelineId, resume?: string) {
    const result = await request('conversation.open', {
      project_path: path, timeline_id: nextTimeline, conversation_id: resume,
      model_override: resume ? undefined : modelChoice ?? undefined,
    });
    const chosen = { conversation_id: result.conversation_id, project_path: result.project_path, timeline_id: result.timeline_id };
    dispatch({ type: 'open', conversation: result });
    setActiveId(result.conversation_id);
    setTimeline(result.timeline_id);
    setDraft('');
    followChat.current = true;
    setRecent(entries => [chosen, ...entries.filter(row => row.conversation_id !== chosen.conversation_id)]);
  }

  function chooseProject() {
    void act('project', async () => {
      const selected = await open({ directory: true, multiple: false, title: '选择 Phainon 工作区' });
      if (typeof selected === 'string') {
        const saved = recent.find(row => row.project_path === selected && row.timeline_id === activeTimeline);
        await openProject(selected, activeTimeline, saved?.conversation_id);
      }
    });
  }

  function newConversation() {
    if (conversation) void act('project', () => openProject(conversation.project_path, activeTimeline));
    else chooseProject();
  }

  function switchTimeline(next: TimelineId) {
    if (next === activeTimeline) return;
    if (!conversation) { setTimeline(next); return; }
    const saved = recent.find(row => row.project_path === conversation.project_path && row.timeline_id === next);
    void act('project', () => openProject(conversation.project_path, next, saved?.conversation_id));
  }

  function reopen(row: ConversationRef) {
    if (row.conversation_id !== activeId) void act('project', () => openProject(row.project_path, row.timeline_id, row.conversation_id));
  }

  function send() {
    const text = draft.trim();
    if (!activeId || !text || !isConnected || activeRun || conversation?.followup || busy.has('send') || busy.has('run-input')) return;
    void act('send', async () => {
      const response = await request('conversation.send', { conversation_id: activeId, text, mode });
      if (!response.accepted) throw new Error('Sidecar 未接收这条消息。');
      setDraft(current => current === draft ? '' : current);
    });
  }

  function sendDuringRun(action: 'steer' | 'followup') {
    const text = draft.trim();
    if (!activeId || !activeRun || !text || !isConnected || busy.has('run-input')) return;
    if (action === 'followup' && conversation?.followup) return;
    const turnId = activeRun.id;
    const params = { conversation_id: activeId, turn_id: turnId, text };
    const setFollowup = (state: 'sending' | 'queued' | 'failed') =>
      dispatch({ type: 'followup', conversationId: activeId, turnId, state });
    void act('run-input', async () => {
      if (action === 'steer') await request('execution.steer', params);
      else {
        setFollowup('sending');
        try {
          const response = await request('execution.followup', params);
          if (!response.accepted) throw new Error('Sidecar 未接收这条追发消息。');
          setFollowup('queued');
        } catch (cause) {
          setFollowup('failed');
          throw cause;
        }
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
    if (activeId) void act(approvalId, async () => {
      await request('approval.resolve', { conversation_id: activeId, approval_id: approvalId, outcome });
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
  return <div className={`shell mode-${mode}${inspector ? ' has-inspector' : ''}`} data-theme={theme}>
    <header className="topbar">
      <div className="brand"><Crest size={33} /><span><strong>白厄</strong><small>PHAINON</small></span></div>
      <div className="mode-tabs" aria-label="交互模式">
        <button aria-pressed={mode === 'chat'} onClick={() => setMode('chat')}><MessageCircle size={15} />陪伴聊天</button>
        <button aria-pressed={mode === 'collab'} onClick={() => setMode('collab')}><Swords size={15} />并肩协作</button>
      </div>
      <div className="top-actions">
        <span className={`connection ${isConnected ? 'connected' : ''}`}><i />{state.status === null ? '正在连接' : isConnected ? '已连接' : '未连接'}</span>
        <select aria-label="界面主题" value={theme} onChange={event => setTheme(event.target.value as Theme)}>
          {Object.entries(THEMES).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
        </select>
      </div>
    </header>

    <div className="layout">
      <nav className="sidebar" aria-label="会话与时间线">
        <div className="sidebar-block">
          <p className="eyebrow">时间线</p>
          <div className="timeline-list">{(Object.keys(TIMELINES) as TimelineId[]).map(id => <button key={id}
            aria-pressed={id === activeTimeline} disabled={busy.has('project')}
            onClick={() => switchTimeline(id)}>
            <span className="timeline-dot" /><span><strong>{TIMELINES[id].title}</strong><small>{TIMELINES[id].era}</small></span>
          </button>)}</div>
        </div>
        <div className="sidebar-block recent-block">
          <div className="sidebar-heading"><p className="eyebrow">本地会话</p><button className="icon-button" aria-label="新建会话" onClick={newConversation} disabled={!isConnected || busy.has('project')}><Plus size={18} /></button></div>
          {recent.length ? <div className="recent-list">{recent.map(row => {
            const preview = state.conversations[row.conversation_id]?.messages
              .find(message => message.role === 'user' && message.text.trim())?.text.trim().replace(/\s+/g, ' ').slice(0, 120);
            const duplicate = !preview && recent.some(other => other.conversation_id !== row.conversation_id
              && other.project_path === row.project_path && other.timeline_id === row.timeline_id);
            const timelineLabel = `${TIMELINES[row.timeline_id].title}${duplicate ? ` · #${row.conversation_id.slice(0, 6)}` : ''}`;
            return <button key={row.conversation_id} aria-current={row.conversation_id === activeId ? 'page' : undefined}
              title={[row.project_path, timelineLabel, preview].filter(Boolean).join('\n')}
              disabled={!isConnected || busy.has('project')} onClick={() => reopen(row)}>
              <Folder size={15} /><span>{projectName(row.project_path)}<small>{timelineLabel}</small>
                {preview ? <small className="recent-preview">{preview}</small> : null}</span>
            </button>;
          })}</div> : <p className="sidebar-empty">打开项目后，会话会保留在这里。</p>}
        </div>
        <div className="sidebar-tools" aria-label="桌面资料">
          <button aria-pressed={inspector === 'library'} onClick={() => setInspector(inspector === 'library' ? undefined : 'library')}><BookOpen size={15} />角色库</button>
          <button aria-pressed={inspector === 'models'} onClick={() => setInspector(inspector === 'models' ? undefined : 'models')}><CircuitBoard size={15} />模型目录</button>
        </div>
        <div className="sidebar-foot"><Crest size={16} /><span>奥赫玛 · 工作台</span></div>
      </nav>

      <main className="conversation" aria-label="对话区">
        <div className="conversation-heading">
          <div className="conversation-context">
            <button className="project-button" title={conversation?.project_path} onClick={chooseProject} disabled={!isConnected || busy.has('project')}>
              <FolderOpen size={16} /><span>{conversation ? projectName(conversation.project_path) : '选择项目'}</span><ArrowUpRight size={12} />
            </button>
            <span className="context-era">{TIMELINES[activeTimeline].title} · {TIMELINES[activeTimeline].era}</span>
          </div>
          {mode === 'collab' && conversation ? <label className="permission-picker"><Shield size={14} />
            <select aria-label="执行权限" value={conversation.permission_preset} disabled={!isConnected || !!activeRun || busy.has('permission')}
              onChange={event => changePermission(event.target.value as PermissionPreset)}>
              {Object.entries(PERMISSIONS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label> : null}
        </div>

        {state.status?.error ? <div className="connection-error" role="alert"><CircleAlert size={16} />{state.status.error.message}</div> : null}
        <div className="chat-scroll" ref={chat} onScroll={event => { const view = event.currentTarget; followChat.current = view.scrollHeight - view.scrollTop - view.clientHeight < 96; }}>
          {conversation?.messages.length ? <div className="transcript" aria-label="会话记录">{conversation.messages.map(message => <article className={`message ${message.role}`} key={message.message_id}>
            <div className="message-byline">{message.role === 'character' ? <><Crest size={16} />白厄</> : '你'}</div>
            <MessageMarkdown text={message.text} />
          </article>)}</div> : <section className="welcome">
            <div className="welcome-crest"><span /><Crest size={102} /><span /></div>
            <p className="welcome-era">{TIMELINES[activeTimeline].title}　/　{TIMELINES[activeTimeline].era}</p>
            <h1>{conversation ? '很高兴见到你。' : '奥赫玛的一隅'}</h1>
            <p>{conversation ? (mode === 'chat' ? '想聊些什么？' : '把想做的事告诉白厄。') : '选定一个项目，与白厄聊天或并肩完成任务。'}</p>
            {conversation ? null : <button className="button primary welcome-action" disabled={!isConnected || busy.has('project')} onClick={chooseProject}><FolderOpen size={16} />打开项目</button>}
          </section>}
        </div>

        <div className="composer-area">
          {approvals.map(approval => <ApprovalStrip key={approval.approval_id} approval={approval} busy={!isConnected || busy.has(approval.approval_id)} choose={outcome => resolveApproval(approval.approval_id, outcome)} />)}
          {diagnostics.map(diagnostic => {
            const phase = conversation?.runs[diagnostic.turn_id]?.phase;
            const eligible = isConnected && conversation?.permission_preset === 'workspace-write'
              && (phase === 'completed' || phase === 'failed' || phase === 'cancelled');
            return <DiagnosticCard key={diagnostic.diagnostic_id} diagnostic={diagnostic}
              repaired={repaired.has(diagnostic.diagnostic_id)} busy={busy.has(diagnostic.diagnostic_id)} eligible={eligible}
              confirm={() => setConfirmation({ kind: 'repair', diagnostic })} />;
          })}
          {error || conversation?.error ? <div className="inline-error" role="alert"><CircleAlert size={15} />{error || conversation?.error}</div> : null}
          {conversation?.followupError ? <div className="inline-error" role="alert"><CircleAlert size={15} />追发失败：{conversation.followupError}</div> : null}
          <form className="composer" onSubmit={onSubmit}>
            <textarea aria-label="输入消息" placeholder={conversation ? (mode === 'collab' ? '告诉白厄，这次一起做什么…' : '和白厄聊聊…') : '打开项目后开始对话'}
              value={draft} disabled={!conversation || !isConnected} onChange={event => setDraft(event.target.value)} onKeyDown={onKey} rows={2} />
            <div className="composer-bottom">
              <small role="status">{conversation?.followup?.state === 'queued' ? '追发已排队，当前回合结束后执行'
                : activeRun ? '古代机械正在执行' : 'Enter 发送 · Shift + Enter 换行'}</small>
              <div className="composer-actions">
                {activeId ? <VoiceControls key={`${activeId}:${mode}`} conversationId={activeId} mode={mode}
                  enabled={isConnected && !activeRun && !conversation?.followup && !busy.has('send')} /> : null}
                {activeRun ? <>
                  <button type="button" className="button quiet" onClick={() => sendDuringRun('steer')} disabled={!draft.trim() || !isConnected || busy.has('run-input')}><CornerDownRight size={14} />中途纠偏</button>
                  <button type="button" className="button quiet cancel" disabled={!isConnected || busy.has('cancel')} onClick={cancel}><Square size={13} />停止</button>
                  <button type="button" className="button primary" onClick={() => sendDuringRun('followup')} disabled={!draft.trim() || !isConnected || !!conversation?.followup || busy.has('run-input')}><Send size={15} />追发</button>
                </> : <button className="button primary" disabled={!draft.trim() || !conversation || !isConnected || !!conversation.followup || busy.has('send') || busy.has('run-input')} type="submit"><Send size={15} />发送</button>}
              </div>
            </div>
          </form>
        </div>
      </main>
      {inspector ? <aside className="inspector" aria-label={inspector === 'library' ? '角色库' : '执行模型目录'}>
        <div className="inspector-heading"><strong>{inspector === 'library' ? '角色库' : '执行模型目录'}</strong>
          <button className="icon-button" aria-label="关闭资料面板" onClick={() => setInspector(undefined)}><X size={17} /></button></div>
        <div className="inspector-content">{inspector === 'library'
          ? <CharacterLibraryPanel request={request} onError={setError} />
          : <>{boundModel ? <p className="bound-model">当前会话：{boundModel.provider} / {boundModel.model}</p> : null}
            <p className="model-scope">用于下次新建会话。</p>
            <DshModelPicker request={request} value={modelChoice} onChange={setModelChoice} locked={false} onError={setError} /></>}</div>
      </aside> : mode === 'collab' ? <Workbench conversation={conversation} /> : null}
    </div>

    {confirmation ? <ConfirmDialog title={confirmation.kind === 'repair' ? '修复工作区权限' : PERMISSIONS[confirmation.preset]}
      close={() => setConfirmation(undefined)} confirm={acceptConfirmation}>
      {confirmation.kind === 'repair' ? <><p>确认后，当前 Windows 账户将获得下列目录及其继承权限的文件和子目录的完全控制权。随后仅重试此前失败的那一次工具调用。</p><code>{confirmation.diagnostic.project_path}</code></>
        : confirmation.preset === 'auto' ? <p>实验模式：DSH 会逐项审查工具调用，通过的操作将在完整访问权限下执行，需要人工裁决的操作会显示审批条。</p>
        : <p>DSH 工具将拥有完整文件访问权限。请确认这个会话需要这档权限。</p>}
    </ConfirmDialog> : null}
  </div>;
}
