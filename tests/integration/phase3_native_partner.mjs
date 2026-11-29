import assert from 'node:assert/strict';

export async function verifyPartner({ page, port, click, waitFor, connect, capture, rows }) {
  async function partnerTarget() {
    const response = await fetch('http://127.0.0.1:' + port + '/json/list');
    assert(response.ok);
    return (await response.json()).find(target => target.type === 'page' && target.url.includes('/partner/index.html'));
  }
  async function resources(owner) {
    return waitFor('模型资源与真实首帧', () => owner.evaluate(() => {
      const mark = performance.getEntriesByName('easel:stage:resources').at(-1);
      if (!document.querySelector('canvas') || !mark) return null;
      return mark.detail;
    }));
  }
  async function heap(owner) {
    await owner.send('HeapProfiler.collectGarbage');
    return (await owner.send('Runtime.getHeapUsage')).usedSize;
  }
  async function ready(owner) {
    await waitFor('可交互的 3D 画布', () => owner.evaluate(() => !!document.querySelector('.stage-3d-canvas[tabindex="0"]')));
  }
  async function switchWithHeldPointer(owner) {
    await ready(owner);
    const point = await owner.evaluate(() => {
      const canvas = document.querySelector('.stage-3d-canvas');
      const { x, y, width, height } = canvas.getBoundingClientRect();
      const state = window.phase3HeldPointer = { canvas, since: performance.now() };
      canvas.addEventListener('pointerdown', event => { state.id = event.pointerId; }, { once: true });
      // 从空白边缘按下，只检查手势生命周期，避免向模型发送对话请求。
      return [0.08, 0.22, 0.75].flatMap(v => [0.05, 0.95].map(u => ({ x: x + width * u, y: y + height * v })))
        .find(point => document.elementFromPoint(point.x, point.y) === canvas) ?? null;
    });
    assert(point, '没有找到画布的可点击边缘');
    const mouse = type => owner.send('Input.dispatchMouseEvent', {
      type, ...point, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1,
    });
    await mouse('mousePressed');
    try {
      assert(await owner.evaluate(() => {
        const { canvas, id } = window.phase3HeldPointer;
        return id !== undefined && canvas.hasPointerCapture(id);
      }), '切换前旧舞台未捕获指针');
      // 保持左键按下时，直接使用主窗会话菜单的真实动作。
      await page.evaluate(() => document.querySelector('.letter-project').click());
      await waitFor('新建会话入口', () => page.evaluate(() => {
        const button = [...document.querySelectorAll('.session-drawer .sidebar-tools button:enabled')]
          .find(button => button.textContent.includes('新建会话'));
        if (!button) return false;
        button.click();
        return true;
      }));
      await waitFor('旧会话画布与 Worker 同时退出', () => owner.evaluate(() => {
        const { canvas, since } = window.phase3HeldPointer;
        return !canvas.isConnected && performance.getEntriesByName('easel:stage:released').at(-1)?.startTime > since;
      }));
    } finally {
      await mouse('mouseReleased');
    }
    await ready(owner);
    assert(await owner.evaluate(() => {
      const { canvas, id } = window.phase3HeldPointer;
      delete window.phase3HeldPointer;
      const current = document.querySelector('.stage-3d-canvas');
      return current !== canvas && !current.hasPointerCapture(id);
    }), '新会话接收了旧画布的按下手势');
    return true;
  }
  async function verifyWorkshop(partner) {
    await ready(partner);
    const activity = (paused, since) => waitFor(paused ? '工坊使伙伴暂停绘制' : '伙伴恢复绘制', () =>
      partner.evaluate((paused, since) => {
        const mark = performance.getEntriesByName('easel:stage:activity').at(-1);
        const notice = document.querySelector('.partner-status[role="status"]')?.textContent.includes('工坊') ?? false;
        const canvas = document.querySelector('.stage-3d-canvas');
        return mark?.startTime > since && mark.detail.active === !paused && notice === paused &&
          canvas?.tabIndex === (paused ? -1 : 0) && { at: mark.startTime, ...mark.detail };
      }, paused, since));
    const since = await partner.evaluate(() => performance.now());
    await click(page, '.easel-stage-picker button', '去工坊看看');
    const paused = await activity(true, since);
    await click(page, '.easel-stage-picker button', '只看画');
    const resumed = await activity(false, paused.at);
    for (const field of ['loadId', 'callbacks', 'physicsSteps']) assert.equal(resumed[field], paused[field], field);
    return { paused, resumed };
  }
  async function verifyUnavailableContext(partner) {
    const context = await partner.evaluateAsync(() => window.__TAURI_INTERNALS__.invoke('stage_partner_context'));
    assert(context.assets?.pmx_url);
    const since = await partner.evaluate(() => performance.now());
    const update = next => page.evaluateAsync(context => window.__TAURI_INTERNALS__.invoke('stage_partner_update', { context }), next);
    let notice;
    try {
      // 通过真实 Tauri 命令验证缺失素材的上下文，并复用原来的真实素材恢复。
      await update({ ...context, assets: null });
      notice = await waitFor('素材不可用时伙伴释放旧角色', () => partner.evaluate(since => {
        const alert = document.querySelector('.partner-status[role="alert"]');
        const released = performance.getEntriesByName('easel:stage:released').at(-1)?.startTime > since;
        return released && !document.querySelector('.stage-3d-canvas') && alert?.textContent.includes('3D 素材不可用') && alert.textContent;
      }, since));
    } finally {
      await update(context);
    }
    await ready(partner);
    return notice;
  }
  for (let index = 0; index < 3; index++) {
    const row = { round: index + 1 };
    rows.push(row);
    await click(page, '.easel-stage-picker button', '移到桌面');
    await waitFor('主窗释放角色并显示召回入口', () => page.evaluate(() =>
      !document.querySelector('.easel-character canvas') && !!document.querySelector('.stage-partner-recall:enabled')));
    const target = await waitFor('原生伙伴 WebView', partnerTarget);
    const partner = await connect(target.webSocketDebuggerUrl);
    try {
      row.partner = await resources(partner);
      row.partnerHeap = await heap(partner);
      if (index === 0) {
        row.workshop = await verifyWorkshop(partner);
        row.partnerSessionSwitch = await switchWithHeldPointer(partner);
        row.unavailable = await verifyUnavailableContext(partner);
      }
      if (index === 2) {
        await click(partner, 'button[aria-label="置顶"]');
        await waitFor('伙伴窗置顶', () => partner.evaluate(() => !!document.querySelector('[aria-label="置顶"][aria-pressed="true"]')));
        row.controls = await page.evaluate(() => {
          const picker = document.querySelector('.easel-stage-picker').getBoundingClientRect();
          const recall = document.querySelector('.stage-partner-recall');
          const { x, y, width, height } = recall.getBoundingClientRect();
          return { pickerHeight: picker.height, recallHeight: height,
            reachable: recall.contains(document.elementFromPoint(x + width / 2, y + height / 2)) };
        });
        assert(row.controls.pickerHeight < 100 && row.controls.reachable, '画签遮住了召回入口');
        await capture();
      }
      if (index === 1) await click(page, '.stage-partner-recall', '请他回来');
      else await click(partner, 'button[aria-label="回到窗口里"]');
    } finally {
      partner.close();
    }
    await waitFor('伙伴页销毁', async () => !(await partnerTarget()));
    await waitFor('主画架恢复', () => page.evaluate(() => !!document.querySelector('.easel-character[data-visible] canvas')));
    row.main = await resources(page);
    row.mainHeap = await heap(page);
    assert.deepEqual(row.partner, rows[0].partner);
    assert.deepEqual(row.main, rows[0].main);
    if (index === 2) row.mainSessionSwitch = await switchWithHeldPointer(page);
  }
}
