import { diffLines } from 'diff';
import { useState } from 'react';
import { AlertTriangle, BadgeCheck, ChevronRight, Cog, FileCode2, FileText, GitBranch, Terminal, Users, X } from 'lucide-react';
import type { Approval, ApprovalOutcome, WorkspaceDiagnostic } from '../../shared/protocol';
import { MessageMarkdown } from './markdown';
import type { ApprovalRecord, Conversation, Run, ToolRecord } from './state';

export function Crest({ size = 28 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <circle cx="24" cy="24" r="14.2" stroke="currentColor" strokeWidth=".9" opacity=".6" />
    <path d="M24 1.5l3 16 14-7-11 12 16 2-16 3 10 11-13-7-3 15-3-15-13 7 10-11-16-3 16-2L7 10.5l14 7 3-16Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
    <path d="m24 17 7 7-7 7-7-7 7-7Z" fill="currentColor" />
  </svg>;
}

const stateLabel: Record<Run['phase'], string> = {
  queued: '已排队', running: '执行中', completed: '已完成', failed: '执行异常', cancelled: '已取消', interrupted: '记录中断',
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

function ToolRow({ tool }: { tool: ToolRecord }) {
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
        <span className={tool.ok === false ? 'status-error' : 'tool-state'}>
          {tool.ok === false ? `DSH 调用异常${tool.error ? ` · ${tool.error}` : ''}` : tool.ok === true ? 'DSH 调用已返回' : 'DSH 调用进行中'}
        </span>
        {exitCode != null ? <span className={exitCode === 0 ? 'tool-state' : 'status-error'}>
          {exitCode === 0 ? '命令成功' : `命令失败 · ${exitLabel}`}
        </span> : null}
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
      {tool.detail != null ? <><h4>原始异常</h4><pre tabIndex={0}>{renderDetail(tool.detail)}</pre></> : null}
      {terminal === undefined && tool.result != null ? <><h4>工具结果</h4><pre tabIndex={0}>{textResult(tool.result) ?? renderDetail(tool.result)}</pre></> : null}
      {tool.diff != null ? <><h4>变更详情</h4><FileChanges value={tool.diff} /></> : null}
    </div> : null}
  </details>;
}

export function WorkLetter({ run, conversation, open, retryVerdict, retryDisabled }: {
  run: Run; conversation: Conversation; open: () => void; retryVerdict: () => void; retryDisabled: boolean;
}) {
  const tools = Object.values(conversation.tools).filter(tool => tool.turnId === run.id);
  const recent = tools.at(-1);
  const failures = tools.filter(tool => tool.ok === false || (tool.exitCode != null && tool.exitCode !== 0));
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
      <AlertTriangle size={13} aria-hidden="true" /> {failures.length} 项工具异常 · {failures.at(-1)?.error ?? failures.at(-1)?.exitCode} · 查看详细记录
    </button> : null}
    {run.phase === 'failed' ? <button type="button" className="work-failure-link" onClick={open}>
      <AlertTriangle size={13} aria-hidden="true" /> {run.error} · 查看原始异常
    </button> : null}
    {run.phase === 'completed' && run.verdict === 'pending' ? <p role="status">白厄正在整理裁决</p> : null}
    {run.phase === 'completed' && run.verdict === 'failed' ? <button type="button" className="work-failure-link"
      disabled={retryDisabled} onClick={retryVerdict}>裁决未完成 · 仅重试裁决</button> : null}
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
    {resolution.outcome === 'allowed-once' ? <span className="approval-seal"><Crest size={19} /></span> : null}
    <strong>{label}</strong><span>{record.command_or_path ?? record.summary}</span><time dateTime={resolution.timestamp}>{seconds} 秒</time>
  </div>;
}

export function Workbench({ conversation, run, close }: { conversation: Conversation; run: Run; close?: () => void }) {
  const tools = Object.values(conversation.tools).filter(tool => tool.turnId === run.id);
  const children = Object.values(conversation.children).filter(child => child.turnId === run.id);
  return <aside className="workbench" aria-label="细节纸 · 古代机械工作记录">
    <div className="workbench-heading">
      <span className="machine-mark"><Cog size={20} strokeWidth={1.5} /></span>
      <div><h2>细节纸</h2><p>古代机械 · 执行记录与工具结果</p></div>
      {close ? <button className="icon-button workbench-close" aria-label="关闭工作记录" onClick={close}><X size={17} /></button> : null}
    </div>
    <div className="workbench-scroll">
      <article className="run">
        <div className="run-title"><strong>{run.title}</strong><span className={`run-badge ${run.phase}`}>{stateLabel[run.phase]}</span></div>
        {run.error ? <div className="status-error"><code>{run.error}</code></div> : null}
        {run.detail != null ? <details className="run-detail"><summary>查看原始异常</summary><pre>{renderDetail(run.detail)}</pre></details> : null}
        {run.assistant ? <div className="run-summary"><MessageMarkdown text={run.assistant} /></div> : null}
        {run.changedFiles?.length ? <ul className="changed-files">{run.changedFiles.map(path => <li key={path}><GitBranch size={12} /><code>{path}</code></li>)}</ul> : null}
        <div className="tool-list">{tools.map(tool => <ToolRow key={tool.id} tool={tool} />)}</div>
      </article>
      {children.length ? <section className="children-work" aria-label="子代理">
        <h3><Users size={14} /> 子代理</h3>
        {children.map(child => <p key={child.id}><span data-state={child.ok == null ? 'running' : child.ok ? 'ok' : 'error'} />{child.caption}</p>)}
      </section> : null}
    </div>
  </aside>;
}

export function ApprovalStrip({ approval, busy, choose }: {
  approval: Approval; busy: boolean; choose: (outcome: ApprovalOutcome) => void;
}) {
  return <section className="approval-strip" aria-label="操作审批">
    <div className="approval-crest"><Crest size={23} /></div>
    <div className="approval-copy">
      <strong>等待你的裁决 <small>{approval.tool_name}</small></strong>
      {approval.summary ? <p>{approval.summary}</p> : null}
      {approval.command_or_path ? <code>{approval.command_or_path}</code> : null}
      {approval.reason ? <p>{approval.reason}</p> : null}
    </div>
    <div className="approval-actions">
      <button className="button amber" disabled={busy} onClick={() => choose('allowed-once')}>允许一次</button>
      <button className="button quiet" disabled={busy} onClick={() => choose('rejected')}>拒绝</button>
      <button className="button quiet" disabled={busy} onClick={() => choose('cancelled')}>取消</button>
    </div>
  </section>;
}

export function DiagnosticCard({ diagnostic, busy, repaired, eligible, confirm }: {
  diagnostic: WorkspaceDiagnostic; busy: boolean; repaired: boolean; eligible: boolean; confirm: () => void;
}) {
  const Icon = repaired ? BadgeCheck : AlertTriangle;
  return <section className={`diagnostic ${repaired ? 'diagnostic-repaired' : ''}`} aria-label="工作区权限诊断">
    <Icon size={19} strokeWidth={1.75} />
    <div>
      <strong>{repaired ? '工作区权限已修复' : diagnostic.summary}</strong>
      <code>{diagnostic.project_path}</code>
      <p>{repaired ? '已请求重试原工具调用，执行结果见工具记录。' : diagnostic.detail}</p>
    </div>
    {repaired ? null : <button className="button quiet" disabled={!eligible || busy} onClick={confirm}>
      {busy ? '正在修复' : eligible ? '查看并修复' : '等待原任务结束'}
    </button>}
  </section>;
}
