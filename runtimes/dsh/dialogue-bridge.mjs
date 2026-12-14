import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

async function send(frame) {
  if (!process.stdout.write(`${JSON.stringify(frame)}\n`)) {
    await once(process.stdout, 'drain');
  }
}

function options({ provider, model, reasoningEffort, messages }) {
  if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model
      || !Array.isArray(messages) || !messages.length) {
    throw new Error('INVALID_DIALOGUE_REQUEST');
  }
  const initial = [];
  const history = [];
  for (const { role, content } of messages) {
    if (!['system', 'developer', 'assistant', 'user'].includes(role) || typeof content !== 'string') {
      throw new Error('INVALID_DIALOGUE_REQUEST');
    }
    if (!history.length && role === 'system') {
      initial.push(content);
      continue;
    }
    const blocks = [{ type: 'text', text: content }];
    if (role === 'user') {
      history.push({ role, content: blocks });
    } else {
      const source = ['system', 'developer'].includes(role) ? { kind: 'system-prompt' } : { kind: 'model', provider, model };
      history.push({ id: randomUUID(), role, source, content: blocks });
    }
  }
  return { provider, model, reasoningEffort, messages: history, system: initial.join('\n\n'), tools: [] };
}

export async function serveDialogue(llm, plugin, catalog) {
  const registered = new Set(llm.listProviders().map(({ id }) => id));
  const builtin = new Set(['deepseek-official']);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  await send({ type: 'ready' });
  for await (const line of input) {
    try {
      const request = JSON.parse(line);
      const provider = typeof request?.provider === 'string' ? request.provider : '';
      const model = typeof request?.model === 'string' ? request.model : '';
      if (!registered.has(provider) && !builtin.has(provider)) {
        await send({
          type: 'error', code: 'PROVIDER_UNREGISTERED', provider, model,
          message: catalog.includes(provider) && plugin.error
            ? `订阅插件 ${plugin.version ?? ''} 不可用。${plugin.error}`
            : '所选对话线路未在桌面 DSH 注册，请在桌面端检查该线路是否启用。',
        });
        continue;
      }
      let finish;
      for await (const chunk of llm.stream(options(request))) {
        if (chunk.type === 'text-delta') await send({ type: 'delta', text: chunk.text });
        if (chunk.type === 'finish') finish = chunk.reason;
      }
      if (!finish) throw new Error('MISSING_DIALOGUE_FINISH');
      await send({ type: 'finish', reason: finish.kind, code: finish.failure?.code, status: finish.failure?.status });
    } catch (error) {
      const known = ['INVALID_DIALOGUE_REQUEST', 'MISSING_DIALOGUE_FINISH'];
      await send({ type: 'error', code: known.includes(error.message) ? error.message : error.code ?? error.name });
    }
  }
}
