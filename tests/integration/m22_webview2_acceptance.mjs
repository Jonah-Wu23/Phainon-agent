import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, open, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { version as osVersion } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const artifacts = join(root, 'desktop/.artifacts/phase2/m22-webview2');
const bundled = 'characters/phainon/pixel/composer_pet/idle_1.gif';
const character = 'm22/pet.gif';
const origin = 'http://phainon-asset.localhost';
const shellOrigin = 'http://tauri.localhost';

function windowProbe(nativePid, action, port = 0) {
  const text = execFileSync('pwsh.exe', ['-NoProfile', '-File', join(here, 'm22_webview2_window.ps1'),
    '-NativePid', String(nativePid), '-Action', action, '-Port', String(port)], { encoding: 'utf8', timeout: 15000 });
  return text ? JSON.parse(text) : null;
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitForPort(port, child) {
  for (let i = 0; i < 60 && child.exitCode === null; i++) {
    const listening = await new Promise(resolve => {
      const socket = connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', error => { resolve(error.code === 'ECONNREFUSED' ? false : error); });
    });
    if (listening instanceof Error) throw listening;
    if (listening) return;
    await delay(250);
  }
  throw new Error('本次 WebView2 未启动 CDP，Tauri exitCode=' + child.exitCode);
}

async function findTarget(port, child) {
  const address = '127.0.0.1:' + port;
  for (let i = 0; i < 40 && child.exitCode === null; i++) {
    const targets = await (await fetch('http://' + address + '/json/list', { signal: AbortSignal.timeout(2000) })).json();
    const pages = targets.filter(t => t.type === 'page' && new URL(t.url).origin === shellOrigin);
    assert(pages.length <= 1, '内嵌 Tauri 页面必须唯一');
    if (pages.length === 1) {
      const url = new URL(pages[0].webSocketDebuggerUrl);
      assert.equal(url.host, address);
      return url;
    }
    await delay(250);
  }
  throw new Error('未出现内嵌 Tauri 页面；请使用新编译的 tauri/custom-protocol 二进制');
}

async function cdp(url) {
  const socket = new WebSocket(url);
  const network = {};
  const violations = [];
  const requests = new Map();
  let id = 0;
  socket.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data);
    const p = m.params;
    if (m.id) requests.get(m.id)?.(m);
    if (m.method === 'Network.requestWillBeSent' && p.request.url.startsWith(origin + '/')) {
      network[p.requestId] = { url: p.request.url, method: p.request.method, type: p.type };
    }
    if (m.method === 'Network.responseReceived' && network[p.requestId]) {
      const r = p.response;
      Object.assign(network[p.requestId], { type: p.type, status: r.status, statusText: r.statusText,
        mimeType: r.mimeType, headers: r.headers, remoteIPAddress: r.remoteIPAddress });
    }
    if (m.method === 'Network.loadingFailed' && network[p.requestId]) {
      Object.assign(network[p.requestId], { errorText: p.errorText, blockedReason: p.blockedReason,
        corsErrorStatus: p.corsErrorStatus });
    }
    if (m.method === 'Audits.issueAdded' && p.issue.code === 'ContentSecurityPolicyIssue') {
      violations.push(p.issue.details.contentSecurityPolicyIssueDetails);
    }
  });
  await Promise.race([once(socket, 'open'), delay(5000, undefined, { ref: false }).then(() => {
    socket.close(); throw new Error('CDP WebSocket 握手超时');
  })]);
  function send(method, params, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const key = ++id;
      const timer = setTimeout(() => { requests.delete(key); reject(new Error('CDP 超时：' + method)); }, timeout);
      requests.set(key, m => {
        clearTimeout(timer);
        requests.delete(key);
        if (m.error) reject(new Error(JSON.stringify(m.error)));
        else resolve(m.result);
      });
      socket.send(JSON.stringify({ id: key, method, params }));
    });
  }
  async function evaluate(fn, ...args) {
    const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  return { send, evaluate, network, violations, close: () => socket.close() };
}

async function onPage(urls) {
  const area = document.createElement('main');
  area.id = 'm22-acceptance';
  area.style.cssText = 'position:fixed;inset:0;z-index:2147483647;overflow:auto;background:#f5f1e8;color:#191919;padding:24px;font:15px system-ui';
  const title = document.createElement('h1');
  title.textContent = 'M2.2 · Phainon Tauri WebView2';
  area.append(title);
  document.body.append(area);
  const gallery = document.createElement('div');
  gallery.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px';
  area.append(gallery);
  return Promise.all(urls.map(async ({ id, url, decode, method = 'GET' }) => {
    const card = document.createElement('section');
    const caption = document.createElement('div');
    caption.textContent = id;
    card.append(caption);
    gallery.append(card);
    const result = { id, url, method };
    if (decode) {
      const image = new Image();
      image.alt = id;
      image.style.cssText = 'display:block;width:188px;height:148px;object-fit:contain;background:#ded9cf';
      card.append(image);
      image.src = url;
      try {
        await image.decode();
        Object.assign(result, { naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight });
      } catch (error) {
        result.decodeError = String(error);
      }
    }
    try {
      const response = await fetch(url, { method, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(8000) });
      const blob = await response.blob();
      result.status = response.status;
      result.statusText = response.statusText;
      result.headers = Object.fromEntries(response.headers);
      result.bytes = blob.size;
      if (!response.ok && blob.size <= 512) result.errorBody = await blob.text();
    } catch (error) {
      result.fetchError = String(error);
    }
    caption.textContent = id + ' · ' + (result.status ?? result.fetchError) + ' · ' + (result.headers?.['content-type'] ?? '')
      + (decode ? ' · ' + (result.decodeError ?? result.naturalWidth + '×' + result.naturalHeight) : '');
    return result;
  }));
}

function annotate(details) {
  let pre = document.getElementById('m22-window-evidence');
  if (!pre) {
    pre = document.createElement('pre');
    pre.id = 'm22-window-evidence';
    document.getElementById('m22-acceptance').append(pre);
  }
  pre.textContent = JSON.stringify(details, null, 2);
}

async function screenshot(page, path, evidence) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  for (const fromSurface of [true, false]) {
    try {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', fromSurface }, 6000);
      await writeFile(path, Buffer.from(data, 'base64'));
      return;
    } catch (error) { evidence.push({ path, fromSurface, error: error.message }); }
  }
}

async function setup(mode, executable, primary, sibling, run) {
  const state = join(run, 'app-data');
  const backdrops = join(run, 'backdrops');
  const chars = join(state, 'characters/m22');
  await mkdir(chars, { recursive: true });
  await mkdir(backdrops);
  if (mode === 'directory') {
    // Junction 只指向本轮新建的空目录，检查是否会在打开该目录前拒绝请求。
    const empty = join(run, 'empty');
    await mkdir(empty);
    await symlink(empty, join(backdrops, 'junction'), 'junction');
  }
  await copyFile(join(root, 'assets/characters/phainon/pixel/composer_pet/attention.gif'), join(chars, 'pet.gif'));
  await copyFile(primary, join(backdrops, 'primary.jpg'));
  await copyFile(sibling, join(backdrops, 'sibling.webp'));
  const fixtures = [
    ['bundled', '/bundled/' + bundled, 'image/gif', join(root, 'assets', bundled)],
    ['characters', '/characters/' + character, 'image/gif', join(chars, 'pet.gif')],
    ['backdrops-primary', '/backdrops/primary.jpg', 'image/jpeg', join(backdrops, 'primary.jpg')],
    ['backdrops-sibling', '/backdrops/sibling.webp', 'image/webp', join(backdrops, 'sibling.webp')],
  ];
  const cases = await Promise.all(fixtures.map(async ([id, endpoint, mime, file]) => ({
    id, url: origin + endpoint, mime, size: (await stat(file)).size,
    status: mode === 'single' && id === 'backdrops-sibling' ? 403 : 200,
    decode: mode !== 'single' || id !== 'backdrops-sibling',
  })));
  cases.push(
    { id: 'forbidden-bundled', url: origin + '/bundled/characters/phainon/not-allowed.gif', status: 403, decode: false },
    { id: 'missing', url: origin + '/characters/m22/missing.gif', status: 404, decode: false },
    { id: 'head', url: origin + '/backdrops/primary.jpg', method: 'HEAD', status: 200, mime: 'image/jpeg', decode: false },
  );
  if (mode === 'directory') {
    cases.push({ id: 'junction', url: origin + '/backdrops/junction/absent.gif', status: 403, decode: false });
  }
  const env = { ...process.env };
  for (const key of ['PHAINON_ROOT', 'PHAINON_APP_DATA', 'PHAINON_BACKDROPS_DIR', 'PHAINON_BACKDROPS_FILE',
    'WEBVIEW2_USER_DATA_FOLDER', 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS', 'WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER']) delete env[key];
  env.PHAINON_ROOT = root;
  env.PHAINON_APP_DATA = state;
  env[mode === 'directory' ? 'PHAINON_BACKDROPS_DIR' : 'PHAINON_BACKDROPS_FILE'] = mode === 'directory' ? backdrops : join(backdrops, 'primary.jpg');
  env.WEBVIEW2_USER_DATA_FOLDER = join(run, 'webview2-profile');
  env.TEMP = env.TMP = join(run, 'temp');
  await mkdir(env.TEMP);
  const port = await freePort();
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port;
  const [stdout, stderr] = await Promise.all(['native-stdout.log', 'native-stderr.log'].map(file => open(join(run, file), 'w')));
  const child = spawn(executable, [], { cwd: root, env, stdio: ['ignore', stdout.fd, stderr.fd], windowsHide: false });
  const exited = once(child, 'exit');
  exited.catch(() => {}); // 启动失败仍会由 once(child, 'spawn') 原样报告。
  try {
    await once(child, 'spawn');
  } finally {
    await Promise.all([stdout.close(), stderr.close()]);
  }
  return { cases, child, exited, port };
}

function check(mode, evidence, cases) {
  const wanted = mode === 'directory' ? ['primary.jpg', 'sibling.webp'] : ['primary.jpg'];
  assert.equal(evidence.sourceSecurity.builtInAssetProtocol, false);
  assert(Array.isArray(evidence.backdrops), JSON.stringify(evidence.backdropsError));
  assert.deepEqual([...evidence.backdrops].sort(), wanted);
  for (const item of cases) {
    const row = evidence.requests.find(r => r.id === item.id);
    assert.equal(row.status, item.status, JSON.stringify(row));
    if (item.decode) {
      assert.equal(row.headers['content-type'], item.mime, item.id);
      assert.equal(row.bytes, item.size, item.id);
      assert(row.naturalWidth > 0 && row.naturalHeight > 0, JSON.stringify(row));
    }
    if (item.method === 'HEAD') {
      assert.equal(row.headers['content-type'], item.mime, item.id);
      assert.equal(row.bytes, 0, item.id);
    }
    if (item.status >= 400) {
      assert.equal(row.headers['content-type'], 'text/plain; charset=utf-8', item.id);
      assert.equal(row.bytes, 0, item.id);
    }
    assert(Object.values(evidence.network).some(r => r.url === item.url && r.type === 'Fetch' && r.method === (item.method ?? 'GET')
      && r.status === item.status && Object.entries(r.headers).some(([k, v]) =>
        k.toLowerCase() === 'access-control-allow-origin' && v === shellOrigin)
      && Object.entries(r.headers).some(([k, v]) => k.toLowerCase() === 'x-content-type-options' && v === 'nosniff')),
    item.id + ' 缺少原生响应、CORS 或 nosniff 记录');
  }
  const { baseline, move, events, armedAt } = evidence.window;
  assert.equal(baseline.hwnd, move.hwnd);
  assert.deepEqual(baseline.before, move.before);
  assert(move.after.x !== move.before.x && move.after.y !== move.before.y, '原生窗口 x/y 必须实际改变');
  assert.deepEqual({ x: move.after.x, y: move.after.y }, move.requested);
  assert(events.some(({ detail, receivedAt }) => detail?.x === move.after.x && detail?.y === move.after.y
    && Number.isFinite(detail.time) && detail.time >= armedAt && detail.time <= receivedAt), '未收到坐标与时钟均匹配的窗口事件');
}

async function runMode(mode, executable, primary, sibling, batch, binary) {
  const run = join(batch, mode);
  const report = join(run, 'probe.json');
  const evidence = { mode, binary, runStartedAt: new Date().toISOString(), os: osVersion() };
  await mkdir(run, { recursive: true });
  const persist = () => writeFile(report, JSON.stringify(evidence, null, 2) + '\n');
  let launched;
  let page;
  try {
    launched = await setup(mode, executable, primary, sibling, run);
    const { cases, child, port } = launched;
    evidence.nativePid = child.pid;
    await waitForPort(port, child);
    evidence.webview = windowProbe(child.pid, 'verify-port', port);
    page = await cdp(await findTarget(port, child));
    evidence.network = page.network;
    evidence.cspViolations = page.violations;
    await page.send('Page.enable');
    await page.send('Network.enable');
    await page.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.send('Audits.enable');
    evidence.context = await page.evaluate(async () => {
      const ready = () => document.getElementById('root')?.childElementCount > 0;
      const end = performance.now() + 6000;
      while (!ready() && performance.now() < end) await new Promise(resolve => setTimeout(resolve, 50));
      return { origin: location.origin, userAgent: navigator.userAgent, rendered: ready(),
        hasTauri: typeof window.__TAURI_INTERNALS__?.invoke === 'function', size: [innerWidth, innerHeight], devicePixelRatio };
    });
    assert.equal(evidence.context.origin, shellOrigin);
    assert(evidence.context.hasTauri && evidence.context.rendered, JSON.stringify(evidence.context));
    evidence.requests = await page.evaluate(onPage, cases);
    const security = JSON.parse(await readFile(join(root, 'desktop/src-tauri/tauri.conf.json'), 'utf8')).app.security;
    evidence.sourceSecurity = { builtInAssetProtocol: security.assetProtocol?.enable ?? false, csp: security.csp };
    const listing = await page.evaluate(async () => {
      try { return { images: await window.__TAURI_INTERNALS__.invoke('list_backdrops') }; }
      catch (error) { return { error }; }
    });
    evidence.backdrops = listing.images ?? null;
    if (!evidence.backdrops) evidence.backdropsError = listing.error;
    const baseline = windowProbe(child.pid, 'read');
    evidence.window = { baseline };
    await page.evaluate(annotate, { mode, before: baseline.before, listBackdrops: evidence.backdrops });
    evidence.screenshotErrors = [];
    await screenshot(page, join(run, 'before.png'), evidence.screenshotErrors);
    evidence.window.armedAt = await page.evaluate(() => {
      window.m22MoveSamples = [];
      window.addEventListener('phainon:window-moved', event => {
        window.m22MoveSamples.push({ detail: event.detail, receivedAt: performance.now() });
      });
      return performance.now();
    });
    const move = evidence.window.move = windowProbe(child.pid, 'move');
    evidence.window.events = await page.evaluate(async ({ x, y }) => {
      const end = performance.now() + 4000;
      while (performance.now() < end && !window.m22MoveSamples.some(e => e.detail?.x === x && e.detail?.y === y)) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return window.m22MoveSamples;
    }, move.after);
    await page.evaluate(annotate, { mode, before: move.before, after: move.after, events: evidence.window.events });
    await screenshot(page, join(run, 'after.png'), evidence.screenshotErrors);
    check(mode, evidence, cases);
    await Promise.all(['before.png', 'after.png'].map(async name => {
      const file = await readFile(join(run, name));
      assert.equal(file.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', name);
    }));
    evidence.passed = true;
  } catch (error) {
    evidence.passed = false;
    evidence.failure = error.stack;
    throw error;
  } finally {
    if (page) page.close();
    if (launched) {
      const { child, exited } = launched;
      try {
        if (child.exitCode === null) windowProbe(child.pid, 'close');
        const exit = await Promise.race([exited, delay(5000, null, { ref: false })]);
        if (!exit) throw new Error('Tauri 窗口关闭超时');
        evidence.nativeExit = exit;
        if (exit[0] !== 0) throw new Error('Tauri 退出异常：' + JSON.stringify(exit));
      } catch (error) {
        evidence.cleanupFailure = error.message;
        if (child.exitCode === null) child.kill();
        if (evidence.passed) {
          evidence.passed = false;
          await persist();
          throw error;
        }
      }
    }
    await persist();
    console.log(mode + ': ' + report);
  }
}

const args = process.argv.slice(2);
const usage = 'node tests/integration/m22_webview2_acceptance.mjs <已重建的 Tauri exe> <本机 .jpg 官图> <另一张本机 .webp 官图> [directory|single|both]';
if (args[0] === '--help') {
  console.log(usage);
} else {
  assert.equal(process.platform, 'win32');
  assert(args.length === 3 || args.length === 4, usage);
  const [executable, primary, sibling] = args.slice(0, 3).map(x => resolve(x));
  const mode = args[3] ?? 'both';
  assert(['directory', 'single', 'both'].includes(mode), usage);
  assert(executable.endsWith('.exe') && /\.jpe?g$/i.test(primary) && /\.webp$/i.test(sibling), usage);
  const binStat = await stat(executable);
  const binary = { path: executable, updatedAt: binStat.mtime.toISOString(), sha256: createHash('sha256').update(await readFile(executable)).digest('hex') };
  const batch = join(artifacts, new Date().toISOString().replaceAll(/[:.]/g, '-'));
  let failed = false;
  for (const selected of (mode === 'both' ? ['directory', 'single'] : [mode])) {
    try { await runMode(selected, executable, primary, sibling, batch, binary); }
    catch (error) { failed = true; console.error(error.stack); }
  }
  if (failed) process.exitCode = 1;
}
