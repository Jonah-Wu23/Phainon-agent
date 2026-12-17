import { diffLines } from 'diff';
import { useAssistantName } from '../../shared/assistant';
import { useState } from 'react';
import { AlertTriangle, BadgeCheck, ChevronRight, Cog, FileCode2, FileText, GitBranch, Terminal, Users, X } from 'lucide-react';
import type { Approval, ApprovalOutcome, PhainonTimeline, WorkspaceDiagnostic } from '../../shared/protocol';
import { MessageMarkdown } from './markdown';
import type { ApprovalRecord, Conversation, Run, ToolRecord } from './state';

export const TIMELINES: Record<PhainonTimeline, { title: string; era: string }> = {
  pre34: { title: '哀丽秘榭', era: '3.4 前' },
  v36_khaslana: { title: '重逢的黎明', era: '3.4 后' },
};

export function projectName(path: string) {
  return path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
}

export function Crest({ size = 28 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <circle cx="24" cy="24" r="14.2" stroke="currentColor" strokeWidth=".9" opacity=".6" />
    <path d="M24 1.5l3 16 14-7-11 12 16 2-16 3 10 11-13-7-3 15-3-15-13 7 10-11-16-3 16-2L7 10.5l14 7 3-16Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
    <path d="m24 17 7 7-7 7-7-7 7-7Z" fill="currentColor" />
  </svg>;
}

const stateLabel: Record<Run['phase'], string> = {
  queued: '已排队', running: '执行中', completed: '已完成', failed: '执行失败', cancelled: '已取消', interrupted: '记录中断',
};

function renderDetail(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2) ?? '';
}

function textResult(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length && value.every(item => item?.type === 'text' && typeof item.text === 'string')) {
    return value.map(item => item.text).join('\n');
  }
}

type FileDiff = { path: string; oldText: string | null; newText: string };

function fileDiff(value: unknown): value is FileDiff {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<FileDiff>;
  return typeof entry.path === 'string' && (entry.oldText === null || typeof entry.oldText === 'string')
    && typeof entry.newText === 'string';
}

function FileChanges({ value }: { value: unknown }) {
  if (!Array.isArray(value) || !value.every(fileDiff)) return <pre tabIndex={0}>{renderDetail(value)}</pre>;
  return value.map(({ path, oldText, newText }, index) => {
    let oldLine = 0, newLine = 0;
    return <figure className="file-diff" key={`${path}:${index}`}>
    <figcaption><GitBranch size={12} /><code>{path}</code></figcaption>
    <pre tabIndex={0} aria-label={`${path} 的变更`}><code>{diffLines(oldText ?? '', newText).flatMap((part, partIndex) => {
      const kind = part.added ? 'added' : part.removed ? 'removed' : 'context';
      const mark = part.added ? '+' : part.removed ? '−' : ' ';
      return part.value.match(/[^\n]*\n|[^\n]+$/g)?.map((line, lineIndex) =>
        <span className={`diff-line ${kind}`} key={`${partIndex}:${lineIndex}`}>
          <span className="diff-number">{part.added ? '' : ++oldLine}</span><span className="diff-number">{part.removed ? '' : ++newLine}</span>
          <span aria-hidden="true">{mark}</span>{line.replace(/\r?\n$/, '')}
        </span>);
    })}</code></pre>
    </figure>;
  });
}

function operationKey(tool: ToolRecord) {
  const { args } = tool;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return;
  // 原生提权重试额外携带授权方式和理由，其余参数必须一致。
  const operation = Object.entries(args)
    .filter(([key]) => key !== 'sandbox_permissions' && key !== 'justification')
    .sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify([tool.name, operation]);
}

function recoveredTools(tools: ToolRecord[], records: ApprovalRecord[]) {
  const recovered = new Set<string>();
  for (const { call_id, resolution } of records) {
    if (resolution?.outcome !== 'allowed-once') continue;
    const retry = tools.find(tool => tool.id === call_id);
    if (!retry || !retry.ok || (retry.exitCode ?? 0) !== 0 || (retry.completedAt ?? 0) <= resolution.cursor) continue;
    if (retry.sandboxInterception) {
      recovered.add(retry.id);
      continue;
    }
    const key = operationKey(retry);
    const startedAt = retry.startedAt;
    if (!key || startedAt === undefined) continue;
    const denied = tools.filter(tool => !recovered.has(tool.id) && tool.ok === false && !tool.exitCode
      && tool.error === 'FS_SANDBOX_DENIED' && (tool.completedAt ?? Infinity) < startedAt
      && operationKey(tool) === key).at(-1);
    if (denied) {
      recovered.add(denied.id);
      recovered.add(retry.id);
    }
  }
  return recovered;
}

function pendingApprovalTools(tools: ToolRecord[], approvals: Approval[]) {
  const pending = new Set<string>();
  for (const { call_id } of approvals) {
    const retry = tools.find(tool => tool.id === call_id);
    if (!retry) continue;
    const intercepted = retry.ok === false && !retry.exitCode && retry.error === 'FS_SANDBOX_DENIED';
    if (intercepted) pending.add(retry.id);
    if (retry.completedAt !== undefined || retry.startedAt === undefined) continue;
    pending.add(retry.id);
    const args = retry.args;
    if (!args || typeof args !== 'object' || !('sandbox_permissions' in args)
      || (args.sandbox_permissions !== 'workspace-write' && args.sandbox_permissions !== 'danger-full-access')) continue;
    const key = operationKey(retry);
    const startedAt = retry.startedAt;
    if (!key) continue;
    // 原生审批关联重试调用；重试前最近一次同操作必须确实被文件沙箱拦截。
    const previous = tools.filter(tool => (tool.startedAt ?? Infinity) < startedAt && operationKey(tool) === key).at(-1);
    if (previous?.ok === false && !previous.exitCode && previous.error === 'FS_SANDBOX_DENIED'
      && (previous.completedAt ?? Infinity) < startedAt) pending.add(previous.id);
  }
  return pending;
}

function toolPresentation(conversation: Conversation, run: Run) {
  const tools = Object.values(conversation.tools).filter(tool => tool.turnId === run.id);
  const records = Object.values(conversation.approvalRecords).filter(record => record.turn_id === run.id);
  const recovered = recoveredTools(tools, records);
  const pending = pendingApprovalTools(tools, Object.values(conversation.approvals).filter(approval => approval.turn_id === run.id));
  return { tools, recovered, pending };
}

function ToolRow({ tool, recovered, pending }: { tool: ToolRecord; recovered: boolean; pending: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = tool.category === 'read' ? FileText : tool.category === 'write' ? FileCode2
    : tool.category === 'shell' ? Terminal : Cog;
  const exitCode = tool.exitCode;
  const exitLabel = exitCode != null && (exitCode >>> 0) === 0xc0000142 ? '0xC0000142' : exitCode;
  const terminal = tool.category === 'shell' ? textResult(tool.result) : undefined;
  return <details className="tool-row" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>
      <span className={`tool-icon tone-${tool.category}`}><Icon size={14} /></span>
      <span className="tool-row-title"><strong>{tool.name}</strong><small>{tool.summary}</small></span>
      <span className="tool-indicators">
        {recovered ? <span className="tool-state">{tool.ok ? '授权后完成' : '先前受限 · 已授权重试'}</span>
          : pending ? <span className="tool-state">等待审批</span>
          : tool.ok === false ? <span className="status-error">操作失败{tool.error ? ` · ${tool.error}` : ''}</span>
          : exitCode ? <span className="status-error">命令失败 · {exitLabel}</span>
          : <span className="tool-state">{tool.ok ? '已完成' : '进行中'}</span>}
        {tool.ok === false && !recovered && !pending && exitCode ? <span className="status-error">退出码 {exitLabel}</span> : null}
      </span>
      <ChevronRight size={13} className="details-chevron" />
    </summary>
    {expanded ? <div className="tool-detail">
      {tool.args !== undefined ? <><h4>调用参数</h4><pre tabIndex={0}>{renderDetail(tool.args)}</pre></> : null}
      {tool.output.length ? <><h4>实时终端输出</h4><div className="terminal-output" tabIndex={0}>
        {tool.output.map(({ stream, text }, index) => <div className={`terminal-segment ${stream}`} key={index}>
          <span>{stream}</span><pre>{text}</pre>
        </div>)}
      </div></> : null}
      {terminal !== undefined ? <><h4>终端结果</h4><pre className="terminal-result" tabIndex={0}>{terminal}</pre></> : null}
      {exitCode != null ? <p>退出码 <code>{exitLabel}</code></p> : null}
      {(recovered || pending) && tool.error ? <p>先前拦截 · <code>{tool.error}</code></p> : null}
      {tool.detail != null ? <><h4>{recovered || pending ? '先前拦截原文' : '原始错误'}</h4><pre tabIndex={0}>{renderDetail(tool.detail)}</pre></> : null}
      {tool.sandboxInterception && tool.error !== 'FS_SANDBOX_DENIED' ? (
        <details>
          <summary>先前拦截原文 · FS_SANDBOX_DENIED</summary>
          <pre tabIndex={0}>{renderDetail(tool.sandboxInterception)}</pre>
        </details>
      ) : null}
      {terminal === undefined && tool.result != null ? <><h4>工具结果</h4><pre tabIndex={0}>{textResult(tool.result) ?? renderDetail(tool.result)}</pre></> : null}
      {tool.diff != null ? <><h4>变更详情</h4><FileChanges value={tool.diff} /></> : null}
    </div> : null}
  </details>;
}

export function WorkLetter({ run, conversation, open, retryVerdict, retryDisabled }: {
  run: Run; conversation: Conversation; open: () => void; retryVerdict?: () => void; retryDisabled: boolean;
}) {
  const { tools, recovered, pending } = toolPresentation(conversation, run);
  const recent = tools.at(-1);
  const failures = tools.filter(tool => !recovered.has(tool.id) && !pending.has(tool.id)
    && (tool.ok === false || (tool.exitCode ?? 0) !== 0));
  const lastFailure = failures.at(-1);
  const lastCode = lastFailure?.error ?? lastFailure?.exitCode;
  const counts = ([['read', '读取'], ['write', '修改'], ['shell', '命令']] as const).flatMap(([category, label]) => {
    const count = tools.filter(tool => tool.category === category).length;
    return count ? [label + ' ' + count] : [];
  });
  return <article className="work-slip" data-phase={run.phase}>
    <button type="button" className="button quiet work-letter" onClick={open}>
      <Cog size={15} /><strong>{run.title}</strong><span className={`run-badge ${run.phase}`}>{stateLabel[run.phase]}</span>
      <ChevronRight size={13} />
    </button>
    {run.phase === 'queued' && run.sourceTurnId ? <p>排在这一轮之后</p> : null}
    {counts.length ? <p>{counts.join(' · ')}</p> : null}
    {run.phase === 'running' && recent ? <p className="work-progress">{recent.summary || recent.name}</p> : null}
    {failures.length ? <button type="button" className="work-failure-link" onClick={open}>
      <AlertTriangle size={13} aria-hidden="true" /> {failures.length} 项操作失败{lastCode != null ? ' · ' + lastCode : ''} · 查看详细记录
    </button> : null}
    {run.phase === 'failed' ? <button type="button" className="work-failure-link" onClick={open}>
      <AlertTriangle size={13} aria-hidden="true" /> {run.error} · 查看原始错误
    </button> : null}
    {run.phase === 'completed' && run.verdict === 'pending' ? <p role="status">{conversation.character_name ?? '白厄'}正在整理裁决</p> : null}
    {run.phase === 'completed' && run.verdict === 'failed' ? retryVerdict
      ? <button type="button" className="work-failure-link" disabled={retryDisabled} onClick={retryVerdict}>裁决未完成 · 仅重试裁决</button>
      : <p>裁决未完成</p> : null}
    {run.phase === 'completed' && run.changedFiles?.length ? <ul className="work-result-files">
      {run.changedFiles.slice(0, 5).map(path => <li key={path}><button type="button" onClick={open}><GitBranch size={12} />{path}</button></li>)}
      {run.changedFiles.length > 5 ? <li>另有 {run.changedFiles.length - 5} 个文件</li> : null}
    </ul> : null}
  </article>;
}

export function ApprovalReceipt({ record }: { record: ApprovalRecord }) {
  const resolution = record.resolution;
  if (!resolution) return null;
  const label = { 'allowed-once': '已允许', rejected: '已拒绝', cancelled: '已取消' }[resolution.outcome];
  const seconds = Math.max(0, Math.round((Date.parse(resolution.timestamp) - Date.parse(record.requestedAt)) / 1000));
  return <div className="approval-receipt" role="status" data-outcome={resolution.outcome} data-stamp={resolution.live && resolution.outcome === 'allowed-once' || undefined}>
    {resolution.outcome === 'allowed-once' ? <span className="approval-seal" aria-hidden="true"><Crest size={19} /></span> : null}
    <strong>{label}</strong><span>{record.command_or_path ?? record.summary}</span><time dateTime={resolution.timestamp}>{seconds} 秒</time>
  </div>;
}

export function Workbench({ conversation, run, close }: { conversation: Conversation; run: Run; close?: () => void }) {
  const assistant = useAssistantName();
  const { tools, recovered, pending } = toolPresentation(conversation, run);
  const children = Object.values(conversation.children).filter(child => child.turnId === run.id);
  return <aside className="workbench" aria-label={'细节纸 · ' + assistant + '工作记录'}>
    <div className="workbench-heading">
      <span className="machine-mark"><Cog size={20} strokeWidth={1.5} /></span>
      <div><h2>细节纸</h2><p>{assistant} · 执行记录与工具结果</p></div>
      {close ? <button className="icon-button workbench-close" aria-label="关闭工作记录" onClick={close}><X size={17} /></button> : null}
    </div>
    <div className="workbench-scroll">
      <article className="run">
        <div className="run-title"><strong>{run.title}</strong><span className={`run-badge ${run.phase}`}>{stateLabel[run.phase]}</span></div>
        {run.error ? <div className="status-error"><code>{run.error}</code></div> : null}
        {run.detail != null ? <details className="run-detail"><summary>查看原始错误</summary><pre>{renderDetail(run.detail)}</pre></details> : null}
        {run.assistant ? <div className="run-summary"><MessageMarkdown text={run.assistant} /></div> : null}
        {run.changedFiles?.length ? <ul className="changed-files">{run.changedFiles.map(path => <li key={path}><GitBranch size={12} /><code>{path}</code></li>)}</ul> : null}
        <div className="tool-list">
          {tools.map(tool => <ToolRow key={tool.id} tool={tool}
            recovered={recovered.has(tool.id)} pending={pending.has(tool.id)} />)}
        </div>
      </article>
      {children.length ? <section className="children-work" aria-label="子代理">
        <h3><Users size={14} /> 子代理</h3>
        {children.map(child => <p key={child.id}><span data-state={child.ok == null ? 'running' : child.ok ? 'ok' : 'error'} />{child.caption}</p>)}
      </section> : null}
    </div>
  </aside>;
}

function displayApprovalReason({ reason, tool_name }: Approval) {
  const autoReview = `Auto review denied tool "${tool_name}"`;
  if (reason === autoReview) return '';
  const prefix = [`${autoReview}: `, 'escalate sandbox to workspace-write: ', 'escalate sandbox to danger-full-access: ']
    .find(prefix => reason?.startsWith(prefix));
  return prefix ? reason?.slice(prefix.length) : reason;
}

export function ApprovalStrip({ approval, busy, choose }: {
  approval: Approval; busy: boolean; choose: (outcome: ApprovalOutcome) => void;
}) {
  const reason = displayApprovalReason(approval);
  return <section className="approval-strip" aria-label="操作审批">
    <div className="approval-crest"><Crest size={23} /></div>
    <div className="approval-copy">
      <strong>等待你的裁决 <small>{approval.tool_name}</small></strong>
      {approval.summary ? <p>{approval.summary}</p> : null}
      {approval.command_or_path ? <code>{approval.command_or_path}</code> : null}
      {reason ? <p>{reason}</p> : null}
      {approval.reason && reason !== approval.reason ? <details>
        <summary>查看原始审批理由</summary><p>{approval.reason}</p>
      </details> : null}
    </div>
    <div className="approval-actions">
      <button className="button amber" disabled={busy} onClick={() => choose('allowed-once')}>允许这一次</button>
      <button className="button quiet" disabled={busy} onClick={() => choose('rejected')}>拒绝</button>
      <button className="button quiet" disabled={busy} onClick={() => choose('cancelled')}>取消</button>
    </div>
  </section>;
}

export function RepairDetails({ diagnostic, command }: { diagnostic: WorkspaceDiagnostic; command: string }) {
  return <>
    <p>确认后，当前 Windows 账户将获得下列目录及其继承权限的文件和子目录的完全控制权。随后只重试一次原命令。</p>
    <code>{diagnostic.project_path}</code>
    <p>原调用 {diagnostic.tool_call_id}</p>
    <code>{command}</code>
    <p>取消后，目录权限保持原状，命令不会执行。</p>
  </>;
}

export function DiagnosticCard({ diagnostic, conversation, busy, repaired, connected, confirm }: {
  diagnostic: WorkspaceDiagnostic; conversation?: Conversation; busy: boolean; repaired: boolean;
  connected: boolean; confirm: (command: string) => void;
}) {
  const phase = conversation?.runs[diagnostic.turn_id]?.phase;
  const tool = conversation?.tools[diagnostic.tool_call_id];
  const args = tool?.turnId === diagnostic.turn_id ? tool.args : undefined;
  const command = args && typeof args === 'object' && 'command' in args && typeof args.command === 'string'
    ? args.command : undefined;
  const eligible = connected && conversation?.permission_preset === 'workspace-write'
    && (phase === 'completed' || phase === 'failed');
  const Icon = repaired ? BadgeCheck : AlertTriangle;
  return <section className={`diagnostic ${repaired ? 'diagnostic-repaired' : ''}`} aria-label="工作区权限诊断">
    <Icon size={19} strokeWidth={1.75} />
    <div>
      <strong>{repaired ? '工作区权限已修复' : diagnostic.summary}</strong>
      <code>{diagnostic.project_path}</code>
      {command ? <code>{command}</code> : <p>缺少原命令，请在工作记录中检查此次调用。</p>}
      <p>{repaired ? '已请求重试原工具调用，执行结果见工具记录。' : diagnostic.detail}</p>
    </div>
    {repaired || !command ? null : <button className="button quiet" disabled={!eligible || busy} onClick={() => confirm(command)}>
      {busy ? '正在修复' : eligible ? '查看并修复' : '等待原任务结束'}
    </button>}
  </section>;
}
