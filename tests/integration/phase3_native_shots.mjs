import assert from 'node:assert/strict';

export async function verifyShots({ page, click, waitFor, screenshot, batch, report }) {
  const ready = () => waitFor('省电光线角色首帧', () => page.evaluate(() => {
    const host = document.querySelector('.easel-character[data-visible][data-lighting="minimal_eco"]');
    const marks = performance.getEntriesByName('easel:stage:resources');
    return host && marks.length > 1 && marks.at(-1).detail;
  }));
  await click(page, 'button[aria-label="省电光线"]');
  report.eco = await ready();
  await click(page, 'button[aria-label="切换为半身"]');
  await waitFor('半身镜头移动结束', () => page.evaluate(() => {
    const marks = performance.getEntriesByName('easel:stage:shot');
    const last = marks.at(-1);
    return last?.detail.shot === 'half' && performance.now() - last.startTime > 1000;
  }));
  report.half = await screenshot(page, batch, 'half-eco', report.nativeWindow);
  await click(page, 'button[aria-label="切换为胸像"]');
  await click(page, 'button[aria-label="切换为自动取景"]');
  await waitFor('自动取景控制', () => page.evaluate(() => document.querySelector('button[aria-label="切换为全身"]')?.textContent.includes('自动取景')));
  assert(report.eco.geometries > 0);
}
