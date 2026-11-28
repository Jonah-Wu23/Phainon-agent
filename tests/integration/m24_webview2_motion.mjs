import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// node tests/integration/m24_webview2_motion.mjs <逐帧证据目录> [本地 CDP 端口 <Vite origin>]
const [, , evidence, port, origin] = process.argv;
assert(evidence && (!port || origin), '需要逐帧证据目录；实时验收还需要本地 CDP 端口和 Vite origin');
const duration = 1800;
const windows = [[1440, 900], [800, 800]];
const directions = ['daybreak', 'ember'];
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));

for (const [width, height] of windows) {
  const result = JSON.parse(await readFile(join(evidence, width + 'x' + height, 'frames-measurement.json'), 'utf8'));
  assert.equal(result.before.width, width);
  assert.equal(result.before.height, height);
  assert.deepEqual(result.sweeps.map(({ report }) => report.direction).sort(), directions);
  for (const { report, rows } of result.sweeps) {
    // rAF 采样不一定命中终点帧；保留至少最后 35ms 内的时钟采样。
    const frames = rows.map(({ at }) => at);
    const end = Math.max(...frames);
    assert(Math.min(...frames) <= 35 && end >= duration - 35 && end <= duration, '录屏未覆盖 1.8s 时钟');
    assert(Math.abs(report.elapsedMs - duration) <= 100, '真实画架运行时间超出 100ms 容差');
    console.log(width + 'x' + height, report.direction, '末帧时钟', end.toFixed(1), 'ms；完帧', report.elapsedMs.toFixed(1), 'ms');
  }
}

if (port) await checkLive();

async function checkLive() {
  const host = '127.0.0.1:' + port;
  const url = 'http://' + host + '/json/list';
  const targets = await (await fetch(url, { signal: AbortSignal.timeout(4000) })).json();
  const target = targets.find(page => page.type === 'page' && new URL(page.url).origin === origin);
  assert(target, '没有找到指定来源的本机 WebView2 页面');
  const endpoint = new URL(target.webSocketDebuggerUrl);
  assert.equal(endpoint.host, host);
  const socket = new WebSocket(endpoint);
  await once(socket, 'open');
  let sequence = 0;
  async function send(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      function complete() {
        clearTimeout(timer);
        socket.removeEventListener('message', receive);
      }
      const timer = setTimeout(() => { complete(); reject(new Error(method + ' 超时')); }, 16000);
      function receive({ data }) {
        const response = JSON.parse(data);
        if (response.id !== id) return;
        complete();
        if (response.error) reject(new Error(response.error.message));
        else resolve(response.result);
      }
      socket.addEventListener('message', receive);
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(fn) {
    const result = await send('Runtime.evaluate', {
      expression: '(' + fn.toString() + ')()', awaitPromise: true, returnByValue: true,
    });
    assert(!result.exceptionDetails, result.exceptionDetails?.exception?.description ?? '实时界面检查失败');
    return result.result.value;
  }
  try {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await evaluate(() => {
      if (!document.querySelector('.chat-scroll article.message')) document.querySelector('.letter-start .recent-list button')?.click();
    });
    for (const [width, height] of windows) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      const seen = [];
      for (const _ of directions) {
        let dock;
        for (let i = 0; i < 60 && !dock; i++) {
          dock = await evaluate(() => {
            if (document.querySelector('.easel-brush') || !document.querySelector('.connection.connected')) return null;
            if (!document.querySelector('.chat-scroll article.message')) return null;
            const frame = document.querySelector('.composer-pet canvas[data-frame]');
            const composer = document.querySelector('.composer');
            if (!frame || !composer || !frame.getBoundingClientRect().height) return null;
            const pet = frame.getBoundingClientRect();
            const paper = composer.getBoundingClientRect();
            return { width: innerWidth, height: innerHeight, gap: paper.top - pet.bottom, inset: paper.right - pet.right };
          });
          if (!dock) await settle(150);
        }
        assert(dock, '真实历史、输入台或已绘制的宠物未就绪');
        assert.equal(dock.width, width);
        assert.equal(dock.height, height);
        assert(Math.abs(dock.gap) <= 1, '宠物脚底离输入台 ' + dock.gap + 'px');
        assert(Math.abs(dock.inset - 20) <= 1, '宠物离输入台右缘 ' + dock.inset + 'px');
        const sweep = await evaluate(() => new Promise((resolve, reject) => {
          const root = document.documentElement;
          const limit = performance.now() + 10000;
          document.querySelector('.letter-name').click();
          const select = () => {
            const other = document.querySelector('.timeline-menu button[aria-pressed="false"]:enabled');
            if (!other) {
              if (performance.now() > limit) { reject(new Error('未找到可切换的时间线')); return; }
              requestAnimationFrame(select);
              return;
            }
            other.click();
            requestAnimationFrame(observe);
          };
          function observe() {
            const direction = root.dataset.letterSweep;
            const clock = direction && document.getAnimations().find(animation => animation.animationName === 'letter-sweep-clock');
            if (clock?.currentTime != null) {
              const duration = clock.effect.getComputedTiming().duration;
              const css = root.style.getPropertyValue('--letter-sweep-time');
              clock.finished.then(() => resolve({ direction, duration, css }), reject);
            } else if (performance.now() > limit) reject(new Error('没有实际播放的时间线时钟'));
            else requestAnimationFrame(observe);
          }
          requestAnimationFrame(select);
        }));
        assert.equal(sweep.duration, duration);
        assert.equal(sweep.css, duration + 'ms');
        seen.push(sweep.direction);
        console.log(width + 'x' + height, sweep.direction, '时钟', sweep.duration, 'ms；脚底间距', dock.gap, 'px；右距', dock.inset, 'px');
      }
      assert.deepEqual(seen.sort(), directions);
    }
  } finally {
    await send('Emulation.clearDeviceMetricsOverride');
    await send('Emulation.setEmulatedMedia', { features: [] });
    socket.close();
  }
}
