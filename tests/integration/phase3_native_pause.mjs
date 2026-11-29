import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export async function verifyPause({ page, click, waitFor, report, windowProbe, pid }) {
  const mark = (active, since) => waitFor('Worker 回报 ' + active, () => page.evaluate(([active, since]) => {
    const entry = performance.getEntriesByName('easel:stage:activity').at(-1);
    return entry?.startTime > since && entry.detail.active === active && { at: entry.startTime, ...entry.detail };
  }, [active, since]));
  await waitFor('白厄在画架上', () => page.evaluate(() => !!document.querySelector('.easel-character[data-visible]')));
  await delay(750);
  const pauses = {};
  for (const reason of ['资料面板', '主窗最小化']) {
    const since = await page.evaluate(() => performance.now());
    if (reason === '资料面板') await click(page, 'button[aria-label="模型目录"]');
    else windowProbe(pid, 'minimize', 0, report.nativeWindow.hwnd);
    const before = await mark(false, since);
    const hidden = await page.evaluate(() => document.hidden);
    if (reason === '资料面板') assert.equal(hidden, false);
    await delay(1500);
    if (reason === '主窗最小化') windowProbe(pid, 'restore', 0, report.nativeWindow.hwnd);
    else await click(page, 'button[aria-label="关闭资料面板"]');
    const after = await mark(true, before.at).catch(async cause => {
      const state = await page.evaluateAsync(async () => ({ hidden: document.hidden, minimized: await window.__TAURI_INTERNALS__.invoke('plugin:window|is_minimized'),
        activity: performance.getEntriesByName('easel:stage:activity').slice(-5).map(e => [e.startTime, e.detail]),
        stage: document.querySelector('.easel')?.dataset.stage, error: document.querySelector('.easel-stage-caption')?.innerText }));
      throw new Error(reason + '还原后：' + JSON.stringify(state), { cause });
    });
    assert(before.physicsSteps > 0);
    for (const key of ['callbacks', 'physicsSteps', 'loadId']) assert.equal(after[key], before[key]);
    pauses[reason] = { before, after, hidden };
    await delay(500);
  }
  report.pauses = pauses;
  if (process.env.PHAINON_LONG_PAUSE === '1') {
    const baseline = await page.evaluate(() => ({ at: performance.now(), loads: performance.getEntriesByName('easel:stage:resources').length }));
    await click(page, 'button[aria-label="模型目录"]');
    const start = Date.now();
    await waitFor('暂停十分钟后清除画布', () => page.evaluate(at => performance.getEntriesByName('easel:stage:released').at(-1)?.startTime > at && !document.querySelector('.stage-3d-canvas'), baseline.at), 640000, 2000);
    report.releaseMs = Date.now() - start;
    assert(report.releaseMs >= 599000);
    await click(page, 'button[aria-label="关闭资料面板"]');
    await waitFor('释放后重建角色', () => page.evaluate(count => performance.getEntriesByName('easel:stage:resources').length > count && !!document.querySelector('.easel-character[data-visible] canvas'), baseline.loads));
  }
  await click(page, '.easel-stage-picker button', '去工坊看看');
  await waitFor('工坊独占画架', () => page.evaluate(() => document.querySelector('.easel')?.dataset.stage === 'workshop' && !document.querySelector('.stage-3d-canvas')));
  report.workshop = true;
}
