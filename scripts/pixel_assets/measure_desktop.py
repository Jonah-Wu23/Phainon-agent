from playwright.sync_api import expect, sync_playwright

from capture_desktop import enter_workshop


# 在 WebView 的 WebGL API 入口计数；只记录实际提交绘制的动画帧。
MEASURE = '''async () => {
  const gl = document.querySelector('.pixel-room-canvas canvas').getContext('webgl2');
  const proto = Object.getPrototypeOf(gl), old = {}, rows = [];
  let n = 0, began = 0;
  for (const key of ['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced']) {
    old[key] = proto[key];
    proto[key] = function(...args) { if (this === gl) n++; return old[key].apply(this,args); };
  }
  const original = window.requestAnimationFrame;
  window.requestAnimationFrame = fn => original.call(window, now => {
    n = 0; began = performance.now(); fn(now);
    if (n) rows.push([n, performance.now()-began]);
  });
  await new Promise(done => setTimeout(done, 3500));
  window.requestAnimationFrame = original;
  for (const key in old) proto[key] = old[key];
  return {frames:rows.length, maxDraws:Math.max(0,...rows.map(r=>r[0])),
    maxMs: Math.max(0,...rows.map(r=>r[1])), meanMs: rows.length ? rows.reduce((s,r)=>s+r[1],0)/rows.length : 0};
}'''

if __name__ == '__main__':
    with sync_playwright() as playwright:
        page = playwright.chromium.connect_over_cdp('http://127.0.0.1:19228').contexts[0].pages[0]
        enter_workshop(page)
        stage = page.locator('.easel')
        brush = page.locator('[data-stage-brush]')
        visit = page.locator('.pixel-visit')
        brush.wait_for(state='detached')
        print('工坊', page.evaluate(MEASURE), flush=True)
        visit.click()
        expect(page.locator('[data-stage-brush="artwork"]')).to_be_visible()
        expect(stage).to_have_attribute('data-stage', 'artwork')
        brush.wait_for(state='detached')
        paused = page.evaluate(MEASURE)
        assert paused['frames'] == 0
        print('切走', paused, flush=True)
        page.emulate_media(reduced_motion='reduce')
        visit.click()
        expect(page.locator('[data-stage-brush="workshop"].reduced')).to_be_visible()
        expect(stage).to_have_attribute('data-stage', 'workshop')
        brush.wait_for(state='detached')
        page.clock.install()
        visit.click()
        expect(stage).to_have_attribute('data-stage', 'artwork')
        brush.wait_for(state='detached')
        page.clock.fast_forward(600_001)
        canvas = page.locator('.pixel-room-canvas canvas')
        expect(canvas).to_have_count(0)
        visit.click()
        expect(canvas).to_be_visible()
        print('暂停十分钟后释放，重入恢复', flush=True)
        page.emulate_media(reduced_motion=None)
        page.reload()
