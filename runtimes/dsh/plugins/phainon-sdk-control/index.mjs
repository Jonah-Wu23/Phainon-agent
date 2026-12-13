import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installToolReplay, toolReplayWakeSource } from './tool-replay.mjs';

const desktop = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
const load = name => import(pathToFileURL(desktop.resolve(name)));
const { HarnessSdkJsonRpcServer, Config } = await load('@deepseek-ai/dsh-sdk-jsonrpc-server');
const { JsonRpcLineTransport } = await load('@deepseek-ai/dsh-sdk-protocol');
const { parseCommand } = await load('@deepseek-ai/dsh-commands');
const { createUserMessage, createToolResultMessage } = await load('@deepseek-ai/dsh-llm');
const { Context } = await load('@deepseek-ai/cordis');
const sessionStoreName = '@deepseek-ai/dsh-session-store';
let sessionStorePath;
try {
  sessionStorePath = desktop.resolve(sessionStoreName);
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}
const sessionStore = sessionStorePath === undefined ? {} : await import(pathToFileURL(sessionStorePath));
const resumePermissionMode = typeof sessionStore.appendPluginRecord === 'function';
const { appendPluginRecord } = resumePermissionMode ? sessionStore : await load('@deepseek-ai/dsh-session');
export { Config };
export const name = 'phainon-sdk-control';
export const inject = [
  'agents', 'commands', 'workingDirectory', 'systemPrompt', 'permissionPresets', 'tools', 'sessions',
];

export function apply(ctx, config) {
  const wire = new JsonRpcLineTransport(process.stdin, process.stdout);
  const server = new HarnessSdkJsonRpcServer(ctx, wire, config);
  const hostCommand = new AsyncLocalStorage();
  const cancelledTurns = new WeakMap();
  const replay = installToolReplay(ctx, { appendPluginRecord, createUserMessage, createToolResultMessage });
  ctx.provide('sdkSessionActivation', { ready: true });
  const instructions = process.env.PHAINON_DSH_INSTRUCTIONS;
  delete process.env.PHAINON_DSH_INSTRUCTIONS;
  if (instructions) {
    ctx.systemPrompt.section({ name: 'phainon-developer', order: 100, text: instructions, interpolate: false });
  }
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame.type !== 'chunk') return;
    const { type, text } = frame.chunk;
    if (type === 'text-delta' || type === 'reasoning-delta') {
      wire.notify('session.delta', { sessionId: agent.id, kind: type === 'text-delta' ? 'text' : 'reasoning', delta: text });
    }
  });
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    if (message.source.kind === 'user' || message.source.kind === toolReplayWakeSource) {
      wire.notify('session.claimed', { sessionId: agent.id, messageId: message.id, turn });
    }
  });

  function openedAgent(sessionId) {
    const agent = ctx.agents.get(sessionId);
    if (!agent || agent.session.header.origin === 'subagent') throw new Error('SDK 主会话尚未打开');
    return agent;
  }

  const staleTurn = '目标回合已结束、已取消或已切换';
  function matchingTurn(agent, expectedTurn) {
    if (!Number.isSafeInteger(expectedTurn) || expectedTurn < 1) {
      throw new TypeError('expectedTurn 必须为正整数');
    }
    const turn = ctx.agents.turnBoundaryOf(agent.session);
    if (agent.status !== 'running' || turn.openTurnStartSeq === null || turn.lastTurn !== expectedTurn
        || cancelledTurns.get(agent.session) === turn.openTurnStartSeq) {
      return undefined;
    }
    return turn;
  }

  function registerControl(command, description, handler) {
    ctx.effect(() => ctx.commands.register({
      name: command,
      definitionId: `${name}/${command}`,
      description,
      handler: ({ agent, signal }) => {
        // 控制参数只来自当前 stdio 请求；命令文本自身不能声明用户授权。
        const request = hostCommand.getStore();
        if (!request || request.agent !== agent || request.command !== command || request.used) {
          throw new Error('回合命令须由 SDK 控制请求发起');
        }
        request.used = true;
        signal.throwIfAborted();
        const turn = matchingTurn(agent, request.expectedTurn);
        if (!turn) return { kind: 'error', text: staleTurn };
        handler(request, turn);
        return { kind: 'success' };
      },
    }));
  }

  registerControl('steer', '在当前回合的下一步插入指令', request => {
    const message = createUserMessage({
      content: [{ type: 'text', text: request.text }],
      // Auto Review 只将 kind=user 认作真人授权，角色纠偏保留自己的来源。
      source: { kind: request.source === 'user' ? 'user' : 'phainon-character' },
    });
    request.agent.steer(message);
    request.messageId = message.id;
  });
  registerControl('cancel', '取消当前运行回合', ({ agent }, turn) => {
    cancelledTurns.set(agent.session, turn.openTurnStartSeq);
    agent.cancel({ kind: 'user' }, { keepInbox: true });
  });

  async function executeCommand(agent, line) {
    const execution = await ctx.commands.execute(agent, line, [], AbortSignal.timeout(10000));
    if (!execution) throw new Error('SDK 命令不可用');
    return { kind: 'command', execution };
  }

  async function controlQuery(params) {
    const blocks = params?.contentBlocks;
    if (!Array.isArray(blocks)) return;
    const line = blocks.find(block => block?.type === 'text')?.text;
    if (typeof line !== 'string') return;
    const command = parseCommand(line.trimStart())?.name;
    if (command === 'steer' || command === 'cancel') {
      if (blocks.length !== 1) throw new TypeError('回合命令须占用唯一文本块');
      const { sessionId, source, expectedTurn } = params;
      const agent = openedAgent(sessionId);
      if (ctx.commands.find(agent, command)?.definitionId !== `${name}/${command}`) {
        throw new Error('Phainon 回合命令未注册');
      }
      let text;
      if (command === 'steer') {
        if (!line.startsWith('/steer ') || !(text = line.slice('/steer '.length)).trim()) {
          throw new TypeError('/steer 需要正文');
        }
        if (source !== 'user' && source !== 'character') throw new TypeError('/steer 需要明确来源');
      } else if (line !== '/cancel') {
        throw new TypeError('/cancel 不接收正文');
      }
      const request = { agent, command, source, expectedTurn, text };
      const result = await hostCommand.run(request, () => executeCommand(agent, line));
      return request.messageId === undefined ? result : { ...result, messageId: request.messageId };
    }
    // 此版 SDK 会把无参数 /permission 当作提示词；直接交给原生命令处理器。
    if (blocks.length === 1 && line.trim() === '/permission') {
      await server.getWorkingDirectory({ sessionId: params.sessionId });
      return executeCommand(openedAgent(params.sessionId), '/permission');
    }
  }

  const root = (Context.root === undefined ? ctx.root : ctx[Context.root]).fiber;
  let exiting = false;
  wire.onRequest(async (method, params) => {
    if (method === 'initialize') await ctx.loader.await();
    if (method === 'session/replay-tool') return replay.start(openedAgent(params.sessionId), params);
    if (['session/prompt', 'session/query', 'session/working-directory/set'].includes(method)
        && typeof params?.sessionId === 'string' && replay.active(ctx.agents.get(params.sessionId))) {
      const blocks = params.contentBlocks;
      if (method !== 'session/query' || blocks?.length !== 1 || blocks[0]?.type !== 'text'
          || blocks[0]?.text !== '/cancel') {
        throw new Error('精准重放只接受当前回合的取消命令');
      }
    }
    if (method === 'session/query') {
      const result = await controlQuery(params);
      if (result !== undefined) return result;
    }
    if (method === 'session/prompt' && Object.hasOwn(params ?? {}, 'expectedTurn')
        && !matchingTurn(openedAgent(params.sessionId), params.expectedTurn)) {
      throw new Error(staleTurn);
    }
    if (method === 'session/permission' || method === 'session/turn-state') {
      const agent = openedAgent(params.sessionId);
      if (method === 'session/permission') {
        return { current: ctx.permissionPresets.current(agent.session), available: ctx.permissionPresets.names };
      }
      const { lastTurn, openTurnStartSeq } = ctx.agents.turnBoundaryOf(agent.session);
      return { lastTurn, openTurnStartSeq, status: agent.status };
    }
    const result = await server.handleRequest(method, params);
    if (method === 'initialize') {
      return { ...result, phainonCapabilities: { resumePermissionMode } };
    }
    if (method === 'shutdown' && !exiting) {
      exiting = true;
      setImmediate(async () => {
        await wire.flush();
        await root.dispose();
        process.exit(0);
      });
    }
    return result;
  });
  ctx.effect(() => {
    wire.start();
    return async () => { await server.shutdown(); wire.close(); };
  });
}
