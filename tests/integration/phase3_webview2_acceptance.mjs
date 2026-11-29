import assert from 'node:assert/strict';
import { verifyPause } from './phase3_native_pause.mjs';
import { verifyShots } from './phase3_native_shots.mjs';
import { verifyPartner } from './phase3_native_partner.mjs';
import { verifyTouches } from './phase3_native_touch.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const artifactRoot = resolve(root, process.env.PHAINON_ACCEPTANCE_ARTIFACTS ?? 'desktop/.artifacts/phase3');
const origin = 'http://tauri.localhost';
const usage = 'node tests/integration/phase3_webview2_acceptance.mjs <Tauri exe> <隔离目录> [--third-party|--third-party-only|--touch|--wardrobe|--fallback|--partner|--shots]';
const timelines = ['pre34', 'v36_khaslana'];
const longTaskLimitMs = 120;
const composer = '.composer textarea[aria-label="输入消息"]';
const stagePicker = '.easel-stage-picker button';

function windowProbe(pid, action, port = 0, hwnd = 0) {
  const output = execFileSync('pwsh.exe', ['-NoProfile', '-File', join(here, 'm22_webview2_window.ps1'),
    '-NativePid', String(pid), '-Action', action, '-Port', String(port), '-Hwnd', String(Number(hwnd))], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  return output ? JSON.parse(output) : null;
}

async function waitFor(label, inspect, ms = 30000, interval = 50) {
  const until = Date.now() + ms;
  do {
    const value = await inspect();
    if (value) return value;
    await delay(interval);
  } while (Date.now() < until);
  throw new Error('等待超时：' + label);
}

async function target(port, child) {
  const host = '127.0.0.1:' + port;
  return waitFor('隔离 Tauri WebView2', async () => {
    assert(child.exitCode === null, 'Tauri 已提前退出：' + child.exitCode);
    let response;
    try { response = await fetch('http://' + host + '/json/list', { signal: AbortSignal.timeout(2000) }); }
    catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') return null;
      throw error;
    }
    assert(response.ok, 'CDP 目标返回 HTTP ' + response.status);
    const pages = (await response.json()).filter(t => t.type === 'page' && new URL(t.url).origin === origin);
    assert(pages.length <= 1, '同一验收进程出现多个 Tauri 页面');
    if (!pages.length) return null;
    const endpoint = new URL(pages[0].webSocketDebuggerUrl);
    assert.equal(endpoint.host, host);
    return endpoint;
  }, 40000, 200);
}

async function connect(endpoint) {
  const socket = new WebSocket(endpoint);
  const pending = new Map();
  let id = 0;
  socket.addEventListener('message', ({ data }) => {
    const value = JSON.parse(data);
    pending.get(value.id)?.(value);
  });
  const handshake = AbortSignal.timeout(5000);
  try {
    await once(socket, 'open', { signal: handshake });
  } catch (error) {
    socket.close();
    throw error;
  }
  function send(method, params = {}) {
    return new Promise((ok, fail) => {
      const key = ++id;
      const timer = setTimeout(() => { pending.delete(key); fail(new Error('CDP 超时：' + method)); }, 15000);
      pending.set(key, value => {
        clearTimeout(timer);
        pending.delete(key);
        if (value.error) fail(new Error(method + ': ' + value.error.message));
        else ok(value.result);
      });
      socket.send(JSON.stringify({ id: key, method, params }));
    });
  }
  async function evaluateValue(awaitPromise, fn, ...args) {
    const result = await send('Runtime.evaluate', {
      expression: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', awaitPromise, returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  return { send, evaluate: (...args) => evaluateValue(false, ...args),
    evaluateAsync: (...args) => evaluateValue(true, ...args),
    close: () => socket.close() };
}

function setupSamples(selector) {
  if (window.phase3Samples) return;
  const tasks = [];
  const inputs = [];
  function collect(entries) {
    for (const task of entries) tasks.push({ at: task.startTime, ms: task.duration });
  }
  const observer = PerformanceObserver.supportedEntryTypes.includes('longtask')
    ? new PerformanceObserver(list => collect(list.getEntries())) : null;
  observer?.observe({ type: 'longtask', buffered: true });
  window.addEventListener('input', event => {
    if (!event.isTrusted || !event.target.matches(selector) || event.inputType !== 'insertText') return;
    const at = performance.now();
    inputs.push({ at, eventTime: event.timeStamp, eventLatencyMs: at - event.timeStamp, value: event.target.value });
  }, true);
  function load(url, since) {
    const start = performance.getEntriesByName('easel:pmx:start', 'mark')
      .findLast(mark => mark.startTime >= since && mark.detail.url === url);
    if (!start) return null;
    const { id } = start.detail;
    const worker = performance.getEntriesByName('easel:pmx:worker-ready', 'mark').find(mark => mark.detail.id === id);
    const end = performance.getEntriesByName('easel:pmx:end', 'mark').find(mark => mark.detail.id === id);
    return { id, start: start.startTime, end: end?.startTime ?? null,
      worker: worker ? { ...worker.detail, at: worker.startTime } : null };
  }
  function longTasks(start, end) {
    if (!observer) return null;
    collect(observer.takeRecords());
    return tasks.filter(task => task.at < end && task.at + task.ms > start);
  }
  window.phase3Samples = { inputs, load, longTasks };
}

async function click(page, selector, text) {
  let pointer;
  const point = await waitFor('可点击：' + (text ?? selector), async () => {
    const next = await page.evaluate((selector, text) => {
      const node = [...document.querySelectorAll(selector)].find(el => !el.disabled && el.getClientRects().length &&
        (!text || el.textContent.includes(text)));
      if (!node) return null;
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }, selector, text);
    if (!next) return null;
    if (next.x !== pointer?.x || next.y !== pointer?.y) {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...next });
      pointer = next;
    }
    return await page.evaluate((selector, text, point, picker) => {
      const hit = document.elementFromPoint(point.x, point.y)?.closest(selector);
      return hit && !hit.disabled && (!text || hit.textContent.includes(text)) &&
        (!picker || Number(getComputedStyle(hit.parentElement).opacity) >= 0.95);
    }, selector, text, next, selector === stagePicker) ? next : null;
  });
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
}

async function tryInput(page, timeline, url, since) {
  const before = await waitFor('PMX 正在加载且输入框可用', () => page.evaluate((selector, timeline, url, since) => {
    const samples = window.phase3Samples;
    const load = samples.load(url, since);
    if (!load || document.querySelector('.easel-shell')?.dataset.timeline !== timeline) return null;
    if (load.end !== null) throw new Error('PMX 加载已结束，未能在加载期间输入');
    const input = document.querySelector(selector + ':enabled');
    if (!input) return null;
    input.focus({ preventScroll: true });
    return { loadId: load.id, value: input.value, at: performance.now(), count: samples.inputs.length };
  }, composer, timeline, url, since), 6000, 15);
  assert.equal(before.value, '', '新建验收副本的输入框已有草稿');
  const text = '验收';
  await page.send('Input.insertText', { text });
  const result = await page.evaluate((selector, before) => ({ value: document.querySelector(selector).value,
    trusted: window.phase3Samples.inputs[before.count], roundTripMs: performance.now() - before.at }), composer, before);
  assert.equal(result.value, text, '真实 WebView2 输入未写入对话框');
  assert.equal(result.trusted?.value, text, '受信任的输入事件未记录到输入字符');
  for (const type of ['keyDown', 'keyUp'])
    await page.send('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
  for (const type of ['keyDown', 'keyUp'])
    await page.send('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  assert.equal(await page.evaluate(selector => document.querySelector(selector).value, composer), '', '验收草稿没有清空');
  return { ...result.trusted, loadId: before.loadId, roundTripMs: result.roundTripMs };
}

async function volumes(dir) {
  const files = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) files.push(...await volumes(path));
    else if (item.isFile()) files.push({ name: item.name, size: (await stat(path)).size });
  }
  return files;
}

async function save(batch, name, body) {
  const files = [...await volumes(artifactRoot), { name, size: Buffer.byteLength(body) }];
  assert(files.length <= 15 && files.filter(x => /\.(png|jpe?g|webp)$/i.test(x.name)).length <= 10 &&
    files.reduce((sum, x) => sum + x.size, 0) <= 20_000_000, 'Phase 3 总产物超过 10 截图 / 15 文件 / 20 MB');
  await writeFile(join(batch, name), body, { flag: 'wx' });
}

async function screenshot(page, batch, name, nativeWindow) {
  await page.evaluate(() => {
    if (document.activeElement?.closest('.easel')) document.activeElement.blur();
  });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
  await waitFor('画架悬停控件收起', () => page.evaluate(() => {
    const picker = document.querySelector('.easel-stage-picker');
    return !picker || Number(getComputedStyle(picker).opacity) === 0;
  }), 4000);
  let data, source = 'cdp', cdpError;
  try {
    ({ data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 92, fromSurface: true }));
  } catch (error) {
    cdpError = error.message;
    const { nativePid } = nativeWindow;
    const { x, y, right, bottom } = windowProbe(nativePid, 'read').before;
    data = execFileSync('pwsh.exe', ['-NoProfile', '-File', join(here, 'phase3_native_window.ps1'),
      '-NativePid', String(nativePid), '-X', String(x), '-Y', String(y), '-Width', String(right - x),
      '-Height', String(bottom - y)], { windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 20_000_000 });
    source = 'win32';
  }
  const image = Buffer.from(data, 'base64');
  assert.equal(image.subarray(0, 2).toString('hex'), 'ffd8', 'CDP 未返回 JPEG');
  await save(batch, name + '.jpg', image);
  return { file: name + '.jpg', source, cdpError };
}

async function measure(page, batch, report, outfit, activate, expected, timeline = outfit) {
  const activationAt = await page.evaluate(() => performance.now());
  const row = { outfit, timeline, activationAt, expected };
  report.scenes.push(row);
  await activate();
  try {
    row.input = await tryInput(page, timeline, expected.url, activationAt);
  } catch (error) { row.inputError = error.message; }
  try {
    row.ready = await waitFor(outfit + ' 模型首帧', () => page.evaluate((timeline, url, since) => {
      const shell = document.querySelector('.easel-shell');
      const area = document.querySelector('.easel');
      if (shell?.dataset.timeline !== timeline) return null;
      const error = area?.querySelector('.easel-stage-caption[data-error] [role="status"]');
      if (error) throw new Error(error.textContent);
      if (window.phase3Samples.load(url, since)?.end == null) return null;
      const canvas = area?.querySelector('.easel-character[data-visible] canvas');
      if (area?.dataset.stage !== '3d' || area.querySelector('.easel-brush') || !canvas?.width || !canvas.height) return null;
      return { at: performance.now(), canvas: [canvas.width, canvas.height], viewport: [innerWidth, innerHeight] };
    }, timeline, expected.url, activationAt), 60000);
  } catch (error) { row.readyError = error.message; }
  try {
    row.screenshot = await screenshot(page, batch, outfit, report.nativeWindow);
  } catch (error) { row.screenshotError = error.message; }
  try {
    Object.assign(row, await page.evaluate((url, timeline, since, end) => {
      const samples = window.phase3Samples;
      const load = samples.load(url, since);
      const until = end ?? performance.now();
      const measures = performance.getEntriesByType('measure');
      const modelPhases = load ? measures.filter(entry => entry.name.startsWith('easel:pmx:') && entry.detail?.id === load.id)
        .map(({ name, startTime, duration, detail }) => ({ name, startTime, duration, detail })) : [];
      const stagePhases = measures.filter(entry => entry.name.startsWith('easel:stage:') && entry.detail?.timeline === timeline &&
        entry.startTime >= since && entry.startTime < until)
        .map(({ name, startTime, duration, detail }) => ({ name, startTime, duration, detail }));
      return { load, modelPhases, stagePhases, longTasks: samples.longTasks(since, until) };
    }, expected.url, timeline, activationAt, row.ready?.at ?? null));
  } catch (error) { row.sampleError = error.message; }
  const { load, input, longTasks } = row;
  const worker = load?.worker;
  const modelVerified = worker?.url === expected.url && worker.bytes === expected.bytes &&
    Number.isInteger(worker.vertices) && worker.vertices > 0 && Number.isInteger(worker.bones) && worker.bones > 0;
  const loadFinished = load?.end != null && load.start <= worker?.at && worker.at <= load.end;
  const inputDuringLoad = loadFinished && input?.loadId === load.id && input.eventTime >= load.start && input.at < load.end;
  row.loadMs = loadFinished ? load.end - load.start : null;
  row.maxLongTaskMs = longTasks ? Math.max(0, ...longTasks.map(task => task.ms)) : null;
  row.problems = [row.readyError, row.screenshotError, row.sampleError,
    !modelVerified && 'Worker 返回的 PMX URL、字节数、顶点或骨骼不符',
    !loadFinished && '未观测到同一次 PMX 加载完整的开始、Worker 返回和结束',
    row.inputError ?? (!inputDuringLoad && '受信任的输入事件未发生在本次 PMX 加载期间'),
    !longTasks && '未取得主线程 longtask 采样',
    row.maxLongTaskMs > longTaskLimitMs && '主线程 longtask 为 ' + row.maxLongTaskMs + ' ms，超过 ' + longTaskLimitMs + ' ms',
  ].filter(Boolean);
}

async function main(executable, isolation, mode) {
  assert.equal(process.platform, 'win32');
  executable = await realpath(executable);
  isolation = await realpath(isolation);
  const dir = relative(root, isolation);
  assert(dir.startsWith('..') || isAbsolute(dir), '数据必须位于工作树外');
  assert(/\.exe$/i.test(executable));
  const inputs = JSON.parse(await readFile(join(isolation, 'phase3-inputs.json'), 'utf8'));
  const thirdOnly = mode === '--third-party-only';
  const required = thirdOnly ? ['luotianyi-v4'] : mode === '--third-party' ? [...timelines, 'luotianyi-v4'] : timelines;
  assert(required.every(outfit => inputs.models[outfit]), '隔离环境缺少所选范围的真实 PMX；请先完成素材导入');
  const runId = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const batch = join(artifactRoot, runId);
  const run = join(isolation, 'native-' + runId);
  await mkdir(run);
  const state = join(run, 'app-data');
  await cp(join(isolation, 'app-data'), state, { recursive: true, filter: source => !source.endsWith('.lock') });
  const models = Object.fromEntries(await Promise.all(required.map(async outfit => {
    const pathname = new URL(inputs.models[outfit].pmx_url).pathname;
    const { size: bytes } = await stat(join(state, decodeURIComponent(pathname.slice(1))));
    return [outfit, { url: 'http://phainon-asset.localhost' + pathname, bytes }];
  })));
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((ok, fail) => server.close(error => error ? fail(error) : ok()));
  const env = { ...process.env, PHAINON_ROOT: root, PHAINON_APP_DATA: state,
    PHAINON_BACKDROPS_DIR: join(isolation, 'backdrops'), PYTHONDONTWRITEBYTECODE: '1',
    WEBVIEW2_USER_DATA_FOLDER: join(run, 'webview2-profile'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port,
    TEMP: join(run, 'temp'), TMP: join(run, 'temp') };
  for (const key of ['PHAINON_BACKDROPS_FILE', 'WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER', 'PYTHONPATH']) delete env[key];
  await mkdir(env.TEMP);
  await mkdir(batch, { recursive: true });
  const report = { executable, scenes: [] };
  const child = spawn(executable, [], { cwd: root, env, stdio: 'ignore', windowsHide: false });
  const exited = once(child, 'exit');
  exited.catch(() => {});
  let page;
  try {
    await once(child, 'spawn');
    const endpoint = await target(port, child);
    report.webview = windowProbe(child.pid, 'verify-port', port);
    report.nativeWindow = windowProbe(child.pid, 'read');
    page = await connect(endpoint);
    await page.send('Page.enable');
    await page.evaluate(setupSamples, composer);
    await waitFor('Sidecar 连接', () => page.evaluate(() => location.origin === 'http://tauri.localhost' &&
      typeof window.__TAURI_INTERNALS__?.invoke === 'function' && !!document.querySelector('.connection.connected')));
    const recent = '.letter-start .recent-list button';
    const openPre34 = async () => {
      await click(page, recent, '哀丽秘榭');
      await waitFor('对话输入框', () => page.evaluate(selector => !!document.querySelector(selector + ':enabled'), composer));
      if (await page.evaluate(s => [...document.querySelectorAll(s)].some(b => b.textContent === '只看画'), stagePicker)) await click(page, stagePicker, '只看画');
    };
    const reloadModel = () => click(page, stagePicker, '近一点看他');
    const switchTimeline = async text => {
      await click(page, '.letter-name');
      await click(page, '.timeline-menu button[aria-pressed="false"]', text);
    };
    if (mode === '--shots' || mode === '--pause') {
      await openPre34();
      await reloadModel();
      if (mode === '--pause') await verifyPause({ page, click, waitFor, report, windowProbe, pid: child.pid });
      else await verifyShots({ page, click, waitFor, screenshot, batch, report });
      report.passed = true;
      return;
    }
    if (mode === '--partner') {
      await openPre34();
      await reloadModel();
      report.roundTrips = [];
      const capture = async () => {
        const { x, y, right, bottom } = report.nativeWindow.before;
        const data = execFileSync('pwsh.exe', ['-NoProfile', '-File', join(here, 'phase3_native_window.ps1'),
          '-NativePid', String(report.nativeWindow.nativePid), '-X', String(x), '-Y', String(y), '-Width', String(right - x),
          '-Height', String(bottom - y)], { windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 20_000_000 });
        await save(batch, 'partner.jpg', Buffer.from(data, 'base64'));
      };
      await verifyPartner({ page, port, click, waitFor, connect, capture, rows: report.roundTrips });
      report.passed = true;
      return;
    }
    if (mode === '--fallback') {
      await openPre34();
      const pmx = join(state, decodeURIComponent(new URL(inputs.models.pre34.pmx_url).pathname.slice(1)));
      await rename(pmx, pmx + '.unavailable');
      try {
        await reloadModel();
        report.fallback = await waitFor('PMX 缺失，官图与信纸可用', () => page.evaluate(selector => {
          const error = document.querySelector('.easel-stage-caption[data-error] [role="status"]');
          const art = document.querySelector('.easel-art [role="img"], .easel-art img');
          const input = document.querySelector(selector + ':enabled');
          if (!error || !art || !input || document.querySelector('.stage-3d-canvas')) return null;
          input.focus();
          return { error: error.innerText, artwork: art.getAttribute('aria-label') || art.alt };
        }, composer));
        await page.send('Input.insertText', { text: '画架暂歇，信纸还能写字。' });
        report.fallback.text = await page.evaluate(selector => document.querySelector(selector).value, composer);
        assert.equal(report.fallback.text, '画架暂歇，信纸还能写字。');
        await screenshot(page, batch, 'fallback', report.nativeWindow);
      } finally {
        await rename(pmx + '.unavailable', pmx);
      }
      report.passed = true;
      return;
    }
    if (mode === '--wardrobe') {
      await openPre34();
      await reloadModel();
      const visible = () => page.evaluate(() => !!document.querySelector('.easel-character[data-visible] canvas'));
      await waitFor('全身舞台', visible);
      await click(page, '[aria-label="服装抽屉"]');
      report.outfits = [];
      for (const id of ['v36_khaslana', 'pre34', 'v36_khaslana', 'pre34', 'v36_khaslana']) {
        const since = await page.evaluate(() => performance.now()), name = id === 'pre34' ? '白厄 · 常服' : '卡厄斯兰那';
        await click(page, '.stage-outfits button', name);
        const resources = await waitFor('新服装完成绘制：' + id, () => page.evaluate((name, since) => {
          const last = performance.getEntriesByName('easel:stage:resources').at(-1);
          const selected = document.querySelector('.stage-outfits [aria-pressed="true"]')?.textContent;
          return last?.startTime > since && selected === name && document.querySelector('.easel-character[data-visible]')
            ? last.detail : null;
        }, name, since));
        await page.send('HeapProfiler.collectGarbage');
        const heap = await page.send('Runtime.getHeapUsage');
        report.outfits.push({ id, ...resources, mainHeapBytes: heap.usedSize });
      }
      await screenshot(page, batch, 'wardrobe', report.nativeWindow);
      report.passed = true;
      return;
    }
    if (mode === '--touch') {
      await openPre34();
      await reloadModel();
      await waitFor('全身舞台', () => page.evaluate(() => !!document.querySelector('.easel-character[data-visible] canvas')));
      report.touches = [];
      const provider = process.env.PHAINON_DIALOGUE_DSH_PROVIDER;
      const model = process.env.PHAINON_DIALOGUE_DSH_MODEL;
      if (provider && model) await page.evaluateAsync((provider, model) => window.__TAURI_INTERNALS__.invoke('sidecar_request', {
        method: 'settings.connections.save', params: { dialogue: { channel: 'dsh_subscription', provider, model } },
      }).then(() => true), provider, model);
      report.touchReply = await verifyTouches(page, report.touches);
      report.passed = true;
      return;
    }
    if (!thirdOnly) {
      await openPre34();
      await measure(page, batch, report, 'pre34', reloadModel, models.pre34);
      await measure(page, batch, report, 'v36_khaslana', () => switchTimeline('重逢的黎明'), models.v36_khaslana);
      report.artwork = {};
      for (const timeline of [...timelines].reverse()) {
        const row = report.artwork[timeline] = {};
        try {
          if (timeline === 'pre34') await switchTimeline('哀丽秘榭');
          await waitFor(timeline + ' 会话', () => page.evaluate(timeline => document.querySelector('.easel-shell')?.dataset.timeline === timeline, timeline));
          await click(page, stagePicker, '只看画');
          row.file = await waitFor(timeline + ' 官图', async () => {
            const state = row.state = await page.evaluate(() => {
              const easel = document.querySelector('.easel');
              return { stage: easel?.dataset.stage, timeline: easel?.dataset.artworkTimeline, file: easel?.dataset.artwork,
                brush: !!easel?.querySelector('.easel-brush'),
                controls: [...(easel?.querySelectorAll('.easel-stage-picker button') ?? [])].map(button => button.textContent.trim()) };
            });
            return state.stage === 'artwork' && state.timeline === timeline && !state.brush && state.file;
          });
          assert(inputs.artwork.includes(row.file), '显示的官图不在隔离输入列表');
          row.screenshot = await screenshot(page, batch, timeline + '-artwork', report.nativeWindow);
        } catch (error) {
          row.error = error.message;
        }
      }
    }
    if (models['luotianyi-v4']) {
      const selected = await page.evaluateAsync(() => window.__TAURI_INTERNALS__.invoke('sidecar_request', {
        method: 'library.outfits.select', params: { character_id: 'phainon', timeline_id: 'pre34', outfit_id: 'luotianyi-v4' },
      }));
      assert.equal(selected.outfit_id, 'luotianyi-v4');
      await page.send('Page.reload');
      await waitFor('重载后本地会话', async () => await page.evaluate(() => !!document.querySelector('.letter-start .recent-list button')));
      await page.evaluate(setupSamples, composer);
    }
    if (models['luotianyi-v4']) {
      await openPre34();
      await measure(page, batch, report, 'luotianyi-v4', reloadModel, models['luotianyi-v4'], 'pre34');
    }
    const failures = report.scenes.filter(row => row.problems.length).map(row => row.outfit + ': ' + row.problems.join('；'));
    for (const [timeline, row] of Object.entries(report.artwork ?? {})) {
      if (row.error) failures.push(timeline + ' 官图：' + row.error);
    }
    assert(!failures.length, failures.join('\n'));
    report.passed = true;
  } catch (error) {
    report.passed = false;
    report.error = error.message;
    throw error;
  } finally {
    page?.close();
    try {
      if (child.pid && child.exitCode === null) windowProbe(child.pid, 'close');
      const exit = await Promise.race([exited, delay(5000, null, { ref: false })]);
      assert(exit && exit[0] === 0, 'Tauri 未正常关闭：' + JSON.stringify(exit));
    } catch (error) {
      if (child.pid && child.exitCode === null) child.kill();
      report.passed = false;
      report.closeError = error.message;
    }
    console.log(batch);
    await save(batch, 'report.json', JSON.stringify(report, null, 2) + '\n');
    if (!report.passed) process.exitCode = 1;
  }
}

const args = process.argv.slice(2);
if (args[0] === '--help') console.log(usage);
else {
  assert(args.length === 2 || (args.length === 3 && ['--third-party', '--third-party-only', '--touch', '--wardrobe', '--fallback', '--partner', '--shots', '--pause'].includes(args[2])), usage);
  await main(args[0], args[1], args[2]);
}
