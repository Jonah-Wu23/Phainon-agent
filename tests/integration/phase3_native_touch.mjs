import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

// 坐标来自 2100 × 1320 的原生全身实拍，按当前 WebView 客户区换算。
const points = [
  ['head', '轻点', '头顶', 1621, 167],
  ['body', '长按', '身体', 1622, 450],
  ['hand', '双击', '手', 1447, 676],
  ['eyes', '轻点', '眼睛', 1614, 242],
  ['face', '轻点', '脸颊', 1619, 256],
  ['body', '拖动', '身体', 1622, 450],
  ['shoulder', '轻点', '肩膀', 1541, 321],
];

export async function verifyTouches(page, rows) {
  const selector = '.transcript .message.character:not([data-streaming])';
  const before = await page.evaluate(s => document.querySelectorAll(s).length, selector);
  const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
  for (const [zone, gesture, part, px, py] of points) {
    const x = px * viewport[0] / 2100;
    const y = py * viewport[1] / 1320;
    const send = (type, clickCount) => page.send('Input.dispatchMouseEvent', {
      type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount,
    });
    const since = await page.evaluate(() => performance.now());
    for (let i = 1; i <= (gesture === '双击' ? 2 : 1); i++) {
      await send('mousePressed', i);
      await delay(gesture === '长按' ? 610 : 42);
      if (gesture === '拖动') {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 35, y, button: 'left', buttons: 1 });
      }
      await send('mouseReleased', i);
    }
    await delay(700);
    const evidence = await page.evaluate((since, text) => ({
      hits: performance.getEntriesByName('easel:stage:touch-feedback').filter(e => e.startTime >= since)
        .map(({ detail }) => ({ zone: detail.hit_zone, ms: detail.renderedAt - detail.inputAt })),
      letter: document.body.innerText.includes(text),
      error: document.querySelector('.easel-stage-caption [role="alert"]')?.textContent,

    }), since, '触摸记录 · ' + gesture + '白厄的' + part);
    rows.push({ zone, gesture, ...evidence });
  }
  assert(rows.every(r => r.hits.length && r.hits.every(h => h.zone === r.zone && h.ms <= 100) && r.letter),
    '原生触摸或信纸未达到要求：' + JSON.stringify(rows));
  const until = Date.now() + 90000;
  while (Date.now() < until) {
    const reply = await page.evaluate((s, n) => document.querySelectorAll(s)[n]?.innerText, selector, before);
    if (reply) return reply;
    await delay(300);
  }
  throw new Error('90 秒内信纸没有出现已完成的角色回复');
}
