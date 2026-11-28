const { appendFileSync } = require('node:fs');
const output = process.env.PHAINON_TEST_WORLDBOOK_TRACE;
const marker = process.env.PHAINON_TEST_WORLDBOOK_MARKER;
const phi = process.env.PHAINON_TEST_WORLDBOOK_PHI;
const original = globalThis.fetch;
const text = (content) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((block) => block.text || '').join('') : '';

// 只记角色与相对位置，保留真实请求和响应。
globalThis.fetch = function (input, init) {
  const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname;
  if (path.endsWith('/responses') && typeof init?.body === 'string') {
    const request = JSON.parse(init.body);
    const frames = Array.isArray(request.input) ? request.input : [];
    const contents = [request.instructions || '', ...frames.map((frame) => text(frame.content))];
    const occurrences = (value) => contents.reduce((n, content) => n + content.split(value).length - 1, 0);
    const query = frames.findIndex((frame) => text(frame.content).includes('请告诉我登记暗号。'));
    const instructions = request.instructions || text(frames[0]?.content);
    appendFileSync(output, JSON.stringify({
      roles: frames.map((frame) => frame.role || null),
      markerCount: occurrences(marker), phiCount: occurrences(phi),
      queryPresent: query >= 0,
      foldedBeforePhi: instructions.includes('直接给出答案，delegation 为 null。') && instructions.includes(marker)
        && instructions.indexOf('直接给出答案，delegation 为 null。') < instructions.indexOf(marker)
        && instructions.indexOf(marker) < instructions.lastIndexOf(phi),
      phiLast: typeof instructions === 'string' && instructions.trimEnd().endsWith(phi),
    }) + String.fromCharCode(10));
  }
  return original.apply(this, arguments);
};
