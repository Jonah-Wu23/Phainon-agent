import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const started = 'plugin:phainon-sdk-control/tool-replay-started';
const completed = 'plugin:phainon-sdk-control/tool-replay-completed';
export const toolReplayWakeSource = 'phainon-tool-replay';
const workspacePreparation = /^(?:Error: )?sandbox-local: windows-acl workspace grant failed(?: and its cleanup also failed)?: /;

function originalWorkspaceCall(session, turn, callId) {
  let cwd = session.header.cwd;
  let original;
  let prepared = false;
  for (const event of session.ownEvents()) {
    const data = event.data;
    if (event.type === started && data.originalCallId === callId && data.originalTurn === turn) {
      throw new Error('该工作区工具调用已占用一次重放许可');
    }
    if (event.type === 'working-directory/change') cwd = data.cwd;
    if (event.type === 'tool/call' && data.turn === turn && data.callId === callId) {
      original = { cwd, name: data.name, arguments: data.arguments };
    }
    if (event.type === 'tool/result' && data.turn === turn && data.message.toolCallId === callId) {
      const content = data.message.content.filter(block => block.type === 'text').map(block => block.text).join('');
      prepared = data.message.isError === true && data.error?.code === 'SANDBOX_PREPARATION_FAILED'
        && [data.error.reason, data.error.message, content].some(text =>
          typeof text === 'string' && workspacePreparation.test(text));
    }
  }
  if (!original?.cwd || !prepared || !['pwsh', 'bash'].includes(original.name)) {
    throw new Error('原生记录未找到符合工作区权限修复条件的 shell 调用');
  }
  return original;
}

export function installToolReplay(ctx, { appendPluginRecord, createUserMessage, createToolResultMessage }) {
  const pending = new WeakMap();
  const requireWorkspaceWrite = agent => {
    if (ctx.permissionPresets.current(agent.session) !== 'workspace-write') {
      throw new Error('精准重放需要原生 workspace-write 权限预设');
    }
  };

  ctx.tools.guard(execution => {
    const replay = pending.get(execution.agent);
    if (!replay) return;
    if (!replay.dispatching || replay.dispatched || execution.parent !== undefined
        || execution.callId !== replay.call.id || execution.name !== replay.call.name
        || !isDeepStrictEqual(JSON.parse(JSON.stringify(execution.arguments)), replay.parsedArgs)) {
      return { reason: '精准重放仅允许来自原记录的一次原生工具执行',
        info: { name: 'PhainonReplayGuard', code: 'REPLAY_SCOPE_DENIED' } };
    }
    replay.dispatched = true;
  });

  ctx.on('agent/pre-step', async ({ agent, messages, turn, step, signal }, next) => {
    const replay = pending.get(agent);
    if (!replay) {
      const decision = await next();
      if (decision.kind !== 'enter' || !decision.messages.some(message => message.source.kind === toolReplayWakeSource)) {
        return decision;
      }
      // 崩溃恢复时，已失效的控制唤醒保持在模型上下文之外。
      return { ...decision, messages: decision.messages.filter(message => message.source.kind !== toolReplayWakeSource) };
    }
    if (replay.claimed || step !== 1 || messages.length !== 1 || messages[0].id !== replay.messageId) {
      throw new Error('精准重放回合需要独占原生待处理消息');
    }
    replay.claimed = true;
    requireWorkspaceWrite(agent);
    if (await ctx.workingDirectory.ensure(agent, signal) !== replay.cwd) {
      throw new Error('会话当前目录与原工具调用的目录不一致');
    }
    const identity = {
      turn, messageId: replay.messageId, originalTurn: replay.originalTurn, originalCallId: replay.originalCallId,
    };
    appendPluginRecord(agent.session, started, {
      ...identity, callId: replay.call.id, name: replay.call.name, arguments: replay.call.arguments,
    });
    // 先持久保留一次性许可，再进入会发生实际副作用的原生工具管道。
    if (!await ctx.sessions.flush(agent.session)) {
      throw new Error('精准重放需要已启用的会话持久化');
    }
    signal.throwIfAborted();
    replay.dispatching = true;
    let batch;
    try {
      batch = await ctx.tools.execute({ agent, signal, calls: [replay.call] });
    } finally {
      replay.dispatching = false;
    }
    if (batch.results.length !== 1 || batch.results[0].callId !== replay.call.id) {
      throw new Error('精准重放收到与原生工具调用不一致的批次结果');
    }
    const { result } = batch.results[0];
    const message = createToolResultMessage({ callId: replay.call.id, content: result.content, isError: result.isError });
    const meta = !result.isError && result.value?.kind === 'foreground'
      ? { ...result.meta, exitCode: result.value.exitCode }
      : result.meta;
    appendPluginRecord(agent.session, completed, {
      ...identity, message,
      ...(result.error?.info === undefined ? {} : { error: result.error.info }),
      ...(meta === undefined ? {} : { meta }),
    });
    await ctx.sessions.flush(agent.session);
    // 空的首步按原生 Agent 规则结束回合，工具结果留在独立审计记录中。
    return { kind: 'enter', messages: [] };
  }, { prepend: true });

  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') pending.delete(agent);
  });

  return {
    active(agent) {
      return pending.has(agent);
    },
    start(agent, params) {
      const { nativeTurn, callId } = params;
      if (Object.keys(params).length !== 3 || !Number.isSafeInteger(nativeTurn) || nativeTurn < 1
          || typeof callId !== 'string' || !callId) {
        throw new TypeError('精准重放需要原会话、原生回合和工具调用标识');
      }
      if (pending.has(agent) || agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) {
        throw new Error('精准重放需要没有待处理消息的空闲会话');
      }
      requireWorkspaceWrite(agent);
      const original = originalWorkspaceCall(agent.session, nativeTurn, callId);
      const message = createUserMessage({ content: [], source: { kind: toolReplayWakeSource } });
      const call = { type: 'tool-call', id: randomUUID(), name: original.name, arguments: original.arguments };
      const replay = {
        cwd: original.cwd, messageId: message.id, originalTurn: nativeTurn, originalCallId: callId,
        call, parsedArgs: JSON.parse(original.arguments),
      };
      pending.set(agent, replay);
      try {
        agent.followup(message);
      } catch (error) {
        pending.delete(agent);
        throw error;
      }
      return { messageId: message.id };
    },
  };
}
