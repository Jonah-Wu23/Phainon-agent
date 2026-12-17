import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { defaultRole, hasGallery, type CharacterSummary } from '../../shared/protocol';
import { usePackTheme } from '../../shared/theme';
import { Album, pickProject } from './Album';
import { AssistantName } from '../../shared/assistant';
import { Check, ChevronDown, CircleAlert, CircuitBoard, FolderOpen, Plus, Settings2, X } from 'lucide-react';
import {
  errorText, onSidecarEvent, onSidecarStatus, request, sidecarStatus,
} from '../../shared/protocol';
import type { ApprovalOutcome, ConversationRef, ModelRoute, PermissionPreset, PhainonTimeline, TimelineId, WorkspaceDiagnostic } from '../../shared/protocol';
import { DshModelPicker } from './library';
import { SettingsView } from './Settings';
import type { SettingsPageId } from './Settings';
import { useDesktopPreferences } from './settings-state';
import type { CardSummary } from './library';
import { LetterTranscript } from './LetterTranscript';
import { DiagnosticCard, projectName, RepairDetails, TIMELINES, Workbench } from './panels';
import { useTouchLetters } from '../stage-3d/easel/touchLetters';
import type { PartnerLocation } from '../stage-3d/easel/useStagePartner';
import { Easel } from './Easel';
import { useEaselPaper } from './EaselPaper';
import { WorkshopEvents } from '../stage-pixel/workshop';
import { LetterSession, useLetterSignals } from './EaselLetters';
import { StageStatus, useStageAssets } from './stage';
import { initialState, reducer } from './state';
import { LetterComposer, PERMISSIONS } from './LetterComposer';
import { useRemoteSelection } from './RemoteSettings';
import { ConfirmDialog } from './ConfirmDialog';
import { RecentConversation } from './RecentConversation';
import { useRuntimeHealth } from './runtime-health';
import { UpdateLetter, useDesktopUpdate } from './DesktopUpdate';

type Confirmation = { kind: 'permission'; preset: 'auto' | 'danger-full-access' } | { kind: 'repair'; diagnostic: WorkspaceDiagnostic; command: string } | { kind: 'delete'; id: string; label: string };
const INSPECTORS = { models: '执行模型目录' } as const;
type Inspector = keyof typeof INSPECTORS;

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [recent, setRecent] = useState<ConversationRef[]>();
  const [inspector, setInspector] = useState<Inspector>();
  const [modelChoice, setModelChoice] = useState<ModelRoute | null>(null);
  const [preferencesPage, setPreferencesPage] = useState<SettingsPageId>();
  const [partnerLocation, setPartnerLocation] = useState<PartnerLocation>('easel');
  const [assetsRevision, setAssetsRevision] = useState(0);
  const [sideMenu, setSideMenu] = useState<'timeline' | 'sessions'>();
  const [cardNames, setCardNames] = useState<Record<string, string>>({});
  const [roles, setRoles] = useState<CharacterSummary[]>([]);
  const [album, showAlbum] = useState(false);
  const [detailRun, setDetailRun] = useState<{ conversationId: string; turnId: string }>();
  const [mechanicalRecipient, setMechanicalRecipient] = useState<string>();
  const [directReceipt, setDirectReceipt] = useState<{ turnId: string; text: string }>();
  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  const [repaired, setRepaired] = useState<Set<string>>(() => new Set());
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [error, setError] = useState<string>();
  const chat = useRef<HTMLDivElement>(null);
  const followChat = useRef(true);
  const isConnected = state.status?.connected === true;
  const desktop = useDesktopPreferences(isConnected);
  const update = useDesktopUpdate();
  const paper = useEaselPaper(() => {
    followChat.current = true;
  }, desktop.settings?.theme ?? 'timeline');
  const { id: activeId, timeline: activeTimeline } = paper.shown;
  const [runtime] = useRuntimeHealth(isConnected && !!activeId);
  useRemoteSelection(activeId, activeTimeline, desktop.galleryKey, isConnected);
  const { draft, setDraft } = paper;
  const conversation = activeId ? state.conversations[activeId] : undefined;
  const characterId = conversation?.character_id ?? defaultRole;
  const characterName = nameOf(conversation);
  const activeEra = hasGallery(activeTimeline) ? `${TIMELINES[activeTimeline].title} · ${TIMELINES[activeTimeline].era}` : undefined;
  const conversationTitle = conversation?.messages.find(message => message.role === 'user' && message.text.trim())?.text.trim().split(/\r?\n/, 1)[0]
    ?? (conversation ? '新会话' : '会话');
  const activeProjectName = conversation ? projectName(conversation.project_path) : undefined;
  const runs = Object.values(conversation?.runs ?? {});
  const activeRun = runs.find(run => run.phase === 'running');
  const openRun = detailRun?.conversationId === activeId && detailRun ? conversation?.runs[detailRun.turnId] : undefined;
  const shownRun = openRun;
  const directRun = activeRun && mechanicalRecipient === activeRun.id ? activeRun : undefined;
  const hasQueuedFollowup = !!activeRun && runs.some(run => run.phase === 'queued' && run.sourceTurnId === activeRun.id);
  const approvals = Object.values(conversation?.approvals ?? {});
  const diagnostics = Object.values(conversation?.diagnostics ?? {});
  const stage = useStageAssets(characterId, activeTimeline, isConnected, assetsRevision);
  const { skin, colors, dark: paperDark, adjustable, choose, easelAssets } = usePackTheme(stage?.assets, paper.light === 'v36_khaslana');
  const touchLetters = useTouchLetters();
  const [workshopEvents] = useState(() => new WorkshopEvents());
  const signals = useLetterSignals(activeId, approvals);

  function nameOf(row?: ConversationRef) {
    const id = row?.character_id ?? defaultRole;
    return row?.character_name ?? cardNames[id] ?? roles.find(role => role.character_id === id)?.name ?? '白厄';
  }

  useEffect(() => {
    let disposed = false;
    const subscriptions = [
      onSidecarEvent(frame => {
        if (disposed) return;
        if (frame.event === 'user.touch' || frame.event === 'conversation.failed') touchLetters.capture([frame]);
        dispatch({ type: 'event', frame });
        signals.capture(frame);
        workshopEvents.capture(frame);
      }),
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
    void request('library.characters.list', {}).then(items => {
      if (!disposed) setRoles(items);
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
      touchLetters.capture(frames);
      dispatch({ type: 'history', conversationId, frames });
    } catch (cause) {
      dispatch({ type: 'history', conversationId, error: errorText(cause) });
    }
  }

  async function openProject(path: string, nextTimeline: TimelineId, nextCharacter: string, resume?: string) {
    if (activeRun || approvals.length) throw new Error(characterName + '还在处理手头的事，请先完成或取消任务。');
    const result = await request('conversation.open', {
      project_path: path, timeline_id: nextTimeline, character_id: nextCharacter, conversation_id: resume,
      model_override: resume ? undefined : modelChoice ?? undefined,
    });
    const { messages: _messages, ...chosen } = result;
    dispatch({ type: 'open', conversation: result });
    paper.select({ id: result.conversation_id, timeline: result.timeline_id });
    setSideMenu(undefined);
    setDetailRun(undefined);
    setRecent(entries => [chosen, ...(entries ?? []).filter(row => row.conversation_id !== chosen.conversation_id)]);
    await loadHistory(result.conversation_id);
  }

  function chooseProject() {
    void act('project', async () => {
      const selected = await pickProject();
      if (selected) {
        const saved = recent?.find(row => row.project_path === selected && row.timeline_id === activeTimeline
          && (row.character_id ?? defaultRole) === characterId);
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
    const saved = recent?.find(row => row.project_path === conversation.project_path && row.timeline_id === next
      && (row.character_id ?? defaultRole) === defaultRole);
    void act('project', () => openProject(conversation.project_path, next, defaultRole, saved?.conversation_id));
  }

  function reopen(row: ConversationRef) {
    if (row.conversation_id !== activeId) void act('project', () =>
      openProject(row.project_path, row.timeline_id, row.character_id ?? defaultRole, row.conversation_id));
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
        setDirectReceipt({ turnId: directRun.id, text }); setMechanicalRecipient(undefined);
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
    if (!confirmation) return;
    setConfirmation(undefined);
    if (confirmation.kind === 'delete') {
      const { id } = confirmation;
      void act('project', async () => {
        await request('conversation.delete', { conversation_id: id });
        setRecent(rows => rows?.filter(row => row.conversation_id !== id));
        dispatch({ type: 'delete', conversationId: id });
        paper.forgetDraft(id);
        setDetailRun(current => current?.conversationId === id ? undefined : current);
        if (id === activeId) { setSideMenu(undefined); paper.select({ timeline: activeTimeline }); }
      });
      return;
    }
    if (!activeId) return;
    if (confirmation.kind === 'permission') { applyPermission(confirmation.preset); return; }
    const { diagnostic_id } = confirmation.diagnostic;
    void act(diagnostic_id, async () => {
      const result = await request('workspace.permission.repair', { conversation_id: activeId, diagnostic_id, confirmed: true });
      if (result.status !== 'repaired') throw new Error('工作区权限修复未完成。');
      setRepaired(old => new Set(old).add(diagnostic_id));
    });
  }
  const boundModel = conversation?.engine_session?.model ?? conversation?.model_override;
  function openRunDetails(turnId: string) {
    if (!activeId) return;
    setInspector(undefined);
    setDetailRun({ conversationId: activeId, turnId });
  }

  function retryVerdict(turnId: string) {
    if (!activeId) return;
    void act(turnId, async () => {
      await request('conversation.verdict.retry', { conversation_id: activeId, turn_id: turnId });
    });
  }

  function openFailure() {
    const failed = runs.filter(run => run.phase === 'failed').at(-1);
    if (failed && activeId) openRunDetails(failed.id);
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
  const recentRows = (recent ?? []).map(row => {
    const preview = state.conversations[row.conversation_id]?.messages.find(message => message.role === 'user' && message.text.trim())?.text.trim().slice(0, 24);
    const name = hasGallery(row.timeline_id) ? TIMELINES[row.timeline_id].title : nameOf(row);
    const cached = state.conversations[row.conversation_id];
    return <RecentConversation key={row.conversation_id} path={row.project_path} project={projectName(row.project_path)}
      name={name} preview={preview} active={row.conversation_id === activeId} disabled={!isConnected || busy.has('project')}
      running={!!cached?.characterStream || Object.values(cached?.runs ?? {}).some(run => run.phase === 'running')}
      open={() => reopen(row)} remove={label => setConfirmation({ kind: 'delete', id: row.conversation_id, label })} />;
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
  const connectionLabel = state.status === null ? '正在连接' : isConnected ? '已连接' : '未连接';
  return <AssistantName.Provider value={stage?.assets?.pack.assistant.name ?? '古代机械'}>
    <div className="shell easel-shell" data-timeline={activeTimeline} data-paper={paperDark ? 'dark' : 'light'}
    data-skin={skin} data-light={paperDark ? 'night' : 'day'} data-motion={desktop.settings?.motion} style={colors}>
    {album && roles.length > 0 && <Album roles={roles} active={characterId} recent={(recent ?? []).map(row => ({
      ...row, last_message_at: state.conversations[row.conversation_id]?.messages.at(-1)?.timestamp ?? row.last_message_at,
    }))} project={conversation?.project_path}
      working={activeRun || approvals.length ? characterName : undefined} cancel={cancel} onClose={() => showAlbum(false)}
      onSelect={(role, saved) => void act('project', async () => {
        const path = conversation?.project_path ?? await pickProject();
        if (!path) return;
        await openProject(path, saved?.timeline_id ?? role.default_timeline, role.character_id, saved?.conversation_id);
        showAlbum(false);
      })} />}
    <div className="letter-paper">
      <div className="easel-paper-base" aria-hidden="true" />
      <div className="easel-paper-front" aria-hidden="true" />
      <header className="letter-topbar">
        <div className="letter-identity"><button className="letter-name" disabled={!isConnected} title="角色收藏册" onClick={() => {
          void request('library.characters.list', {}).then(items => {
            setRoles(items);
            showAlbum(true);
          }, cause => setError(errorText(cause)));
        }}>{characterName}</button>
          {(activeEra || adjustable) && <button className="letter-name" aria-expanded={sideMenu === 'timeline'}
            onClick={() => toggleMenu('timeline')}>{activeEra ?? stage?.assets?.pack.theme.tokens.stage?.[paperDark ? 'dark' : 'light'].label}<ChevronDown size={13} /></button>}
          {sideMenu === 'timeline' && adjustable && <div className="letter-menu timeline-menu">
            {(['light','dark'] as const).map(mode => <button key={mode} onClick={() => { choose(mode); setSideMenu(undefined); }}>{stage?.assets?.pack.theme.tokens.stage?.[mode].label}</button>)}</div>}
          {sideMenu === 'timeline' && activeEra ? <div className="letter-menu timeline-menu">
            {(Object.keys(TIMELINES) as PhainonTimeline[]).map(id => <button key={id} aria-pressed={id === activeTimeline} disabled={busy.has('project')}
              onClick={() => { setSideMenu(undefined); switchTimeline(id); }}>{TIMELINES[id].title} · {TIMELINES[id].era}{id === activeTimeline ? <Check size={14} /> : null}</button>)}
            {approvals.length ? <p>当前对话还有 {approvals.length} 项待批准</p> : null}
          </div> : null}
        </div>
        <LetterSession project={activeProjectName} title={conversationTitle} expanded={sideMenu === 'sessions'}
          onClick={() => toggleMenu('sessions')} />
        <div className="top-actions">
          {runtime && (!runtime.ready || (runtime.plugin?.version && !runtime.plugin.available)) ?
            <button className="runtime-alert" onClick={() => openPreferences('connections')}>
              {runtime.ready ? '检查订阅插件' : '检查 DSH'}
            </button> : null}
          <span className={isConnected ? 'connection connected' : 'connection'} title={connectionError} aria-label={connectionLabel}>
            <i /><span>{connectionLabel}</span>
          </span>
          <button className="icon-button letter-models" aria-label="模型目录" aria-pressed={inspector === 'models'}
            onClick={() => setInspector(inspector === 'models' ? undefined : 'models')}>
            <CircuitBoard size={16} />
          </button>
          <button ref={settingsTrigger} className="icon-button" aria-label="设置" aria-haspopup="dialog" onClick={() => openPreferences()}>
            <Settings2 size={17} />
          </button>
        </div>
      </header>
      <main className="conversation" aria-label="对话区">
        <UpdateLetter update={update} open={() => openPreferences('update')} />
        {connectionError ? <div className="connection-error" role="alert"><CircleAlert size={16} />{connectionError}</div> : null}
        <LetterTranscript
          chat={chat}
          followChat={followChat}
          conversation={conversation && { ...conversation, messages: touchLetters.merge(
            conversation.conversation_id, conversation.messages, characterName), letterFailures: touchLetters.anchorFailures(
            conversation.conversation_id, conversation.letterFailures) }}
          characterName={characterName}
          assets={stage?.assets}
          speaking={signals.speaking}
          connected={isConnected}
          busy={busy}
          recentRows={recentRows} firstRun={recent?.length === 0 && isConnected ? openPreferences : undefined}
          chooseProject={chooseProject}
          openRun={openRunDetails}
          retryVerdict={retryVerdict}
          resolveApproval={resolveApproval}
          directReceipt={directReceipt}
        />

        <div className="composer-area">
          <div className="composer-diagnostics">{stage?.error ? <div className="inline-error" role="alert">舞台素材：{stage.error}</div> : null}
          {signals.fontErrors.map(failure => (
            <div className="inline-error" role="alert" key={failure.family + failure.weight}>
              字体加载失败：{failure.family} · {failure.weight}
            </div>
          ))}
          {diagnostics.map(diagnostic => <DiagnosticCard key={diagnostic.diagnostic_id} diagnostic={diagnostic}
            conversation={conversation} connected={isConnected}
            repaired={repaired.has(diagnostic.diagnostic_id)} busy={busy.has(diagnostic.diagnostic_id)}
            confirm={command => setConfirmation({ kind: 'repair', diagnostic, command })} />)}
          {error ? <div className="inline-error" role="alert" id="letter-error" tabIndex={-1}><CircleAlert size={15} />{error}</div> : null}
          {conversation?.historyError ? <div className="inline-error" role="alert">
            <span>工作记录读取失败：{conversation.historyError}</span>
            <button type="button" className="button quiet" disabled={!isConnected || !!conversation.pendingHistory}
              onClick={() => void loadHistory(conversation.conversation_id)}>重试</button>
          </div> : null}
          {conversation?.followupError ? <div className="inline-error" role="alert"><CircleAlert size={15} />追发失败：{conversation.followupError}</div> : null}</div>
          {conversation ? <StageStatus key={conversation.conversation_id} conversation={conversation} connected={isConnected} assets={stage?.assets}
            pendingApprovalId={approvals.at(0)?.approval_id} approvalAccepted={signals.accepted} onFocusApproval={focusApproval}
            unresolvedPermissionDiagnostic={diagnostics.some(item => !repaired.has(item.diagnostic_id))}
            onOpenError={openFailure} connectionError={connectionError} /> : null}
          <LetterComposer
            openVoice={() => openPreferences('voice')}
            conversationId={activeId}
            characterName={characterName}
            draft={draft}
            setDraft={setDraft}
            permission={conversation?.permission_preset}
            connected={isConnected}
            busy={busy}
            running={!!activeRun}
            direct={!!directRun}
            queued={hasQueuedFollowup}
            settingsOpen={!!preferencesPage}
            shortcut={desktop.settings?.ptt_key}
            choosePermission={changePermission}
            chooseRecipient={direct => setMechanicalRecipient(direct ? activeRun?.id : undefined)}
            send={send}
            cancel={cancel}
          />
        </div>
      </main>
    </div>
    <Easel onAssetsChanged={() => setAssetsRevision(value => value + 1)} timeline={paper.targetLight} assets={easelAssets} onBrush={paper.sweep} onPaperTimeline={paper.settle}
      galleryKey={desktop.galleryKey} motion={desktop.settings?.motion} settingsOpen={!!preferencesPage} onOpenSettings={() => openPreferences('studio')}
      workshop={{ characterId: stage?.assets?.pack.builtin && stage.assets.pack.workshop ? characterId : defaultRole, characterName,
        session: activeId, pixel: conversation?.pixel, connected: isConnected, speaking: signals.speaking,
        typing: !!draft, events: workshopEvents, approval: focusApproval, openFailure: () => {
          const turn = workshopEvents.failedTurn(activeId);
          if (turn) openRunDetails(turn);
          else openFailure();
        },
        focusInput: () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="输入消息"]')?.focus() }}
      workshopHidden={!!(shownRun || inspector || preferencesPage)} powerSaver={desktop.settings?.power_saver}
      partnerActiveDuringWork={desktop.settings?.partner_active_during_work} onPartnerLocation={setPartnerLocation}
      paused={!!(draft || activeRun || approvals.length || shownRun || inspector || preferencesPage || desktop.settings?.power_saver)} />
    {sideMenu === 'sessions' ? <>
      <button className="session-backdrop" tabIndex={-1} aria-label="关闭会话抽屉" onClick={() => setSideMenu(undefined)} />
      <nav className="sidebar session-drawer" aria-label="本地会话">
        <div className="sidebar-heading">
          <strong>本地会话</strong>
          <button className="icon-button" aria-label="关闭会话抽屉" autoFocus onClick={() => setSideMenu(undefined)}>
            <X size={18} />
          </button>
        </div>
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

    {preferencesPage ? <SettingsView firstPage={preferencesPage} timeline={activeTimeline} characterId={characterId} update={update} drafts={paper.drafts}
      connected={isConnected} connectionError={connectionError} desktop={desktop} partnerLocation={partnerLocation} close={closePreferences}
      canStart={isConnected && !busy.has('project')} onCard={startCard} onTimeline={timeline => { closePreferences(); switchTimeline(timeline); }}
      onAssets={() => setAssetsRevision(revision => revision + 1)} onConnections={() => setModelChoice(null)} /> : null}
    {confirmation ? <ConfirmDialog title={confirmation.kind === 'delete' ? '删除这段对话？' : confirmation.kind === 'repair' ? '修复工作区权限' : PERMISSIONS[confirmation.preset]}
      close={() => setConfirmation(undefined)} confirm={acceptConfirmation} danger={confirmation.kind === 'delete'}>
      {confirmation.kind === 'delete' ? <><p className="delete-conversation-label">{confirmation.label}</p><p>这段对话的聊天记录、执行记录和由它产生的记忆会一起删除。本地项目文件夹会保留。</p></>
        : confirmation.kind === 'repair' ? <RepairDetails diagnostic={confirmation.diagnostic} command={confirmation.command} />
        : confirmation.preset === 'auto' ? <p>实验模式：DSH 会逐项审查工具调用，通过的操作将在完整访问权限下执行，需要人工裁决的操作会显示审批条。</p>
        : <p>DSH 工具将拥有完整文件访问权限。请确认这个会话需要这档权限。</p>}
    </ConfirmDialog> : null}
  </div></AssistantName.Provider>;
}
