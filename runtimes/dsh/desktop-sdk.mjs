import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  isProviderId, listCatalog, mergeCatalogEntries, mergePiAiConfig, readConfigurableProviders,
  safeError, safeId,
  selectProviderPatches, subscriptionConfig,
} from './desktop-sdk-catalog.mjs';
import { versionWindow } from './desktop-sdk-version.mjs';

export {
  versionWindow, isProviderId,
  listCatalog, mergeCatalogEntries, mergePiAiConfig, readConfigurableProviders,
  safeError, selectProviderPatches, subscriptionConfig,
};

const subscriptionId = 'dsh-chatgpt-subscription';
const appBoot = '@deepseek-ai/dsh-app-boot';
const profilePatch = fileURLToPath(new URL('./profiles/phainon-sdk/cordis.patch.yml', import.meta.url));

export async function run(mode = 'serve', patchFiles = []) {
  let last = performance.now();
  const timing = phase => {
    const now = performance.now();
    if (process.env.PHAINON_CATALOG_TIMING === '1')
      process.stderr.write(`dsh ${phase} ${Math.round(now-last)}ms\n`);
    last = now;
  };
  const { DSH_HOME, DSH_INSTALL_DIR, DSH_PROFILE, DSH_PROFILE_DIR } = process.env;
  let diagnostic = { phase: 'version-check', code: 'version-mismatch' };
  const warnings = [];
  try {
    const installAnchor = join(DSH_INSTALL_DIR, 'package.json');
    const fromInstall = createRequire(installAnchor);
    const desktopDir = join(DSH_HOME, 'profiles', 'desktop');
    const fromDesktop = createRequire(join(desktopDir, 'package.json'));
    const lock = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
    diagnostic = { phase: 'version-check', code: 'package-read-failed', package: appBoot };
    const semver = createRequire(fromInstall.resolve(`${appBoot}/package.json`))('semver');
    diagnostic.package = '@deepseek-ai/dsh';
    const host = fromInstall('@deepseek-ai/dsh/package.json');
    const matches = (v, range) => semver.satisfies(v, range, { includePrerelease: true });
    const [first, last] = lock.runtimes;
    const runtime = versionWindow(semver, first.baseline, last.baseline, 'rc');
    const packageRange = runtime.range;
    const rangeLabel = `${first.baseline} 至 ${last.baseline} 的 RC 版`;
    const policy = host.version === last.baseline ? last : first;
    const actualVersions = { [host.name]: host.version };
    const node = { version: process.versions.node, required: host.engines?.node ?? policy?.node };
    const supported = lock.runtimes.map(row => row.baseline).join(' 或 ');
    const verified = Object.fromEntries(Object.keys(lock.packages).map(id => [id, policy?.baseline]));
    function incompatible(reason, name = host.name) {
      diagnostic = { phase: 'version-check', code: 'version-mismatch', package: name,
        actual: actualVersions[name], expected: packageRange, rangeLabel };
      if (mode !== 'probe') throw new Error(reason);
      process.stdout.write(JSON.stringify({core: actualVersions, node, supported,
        compatibility: 'incompatible', reason}) + '\n');
    }
    const status = runtime.status(host.version);
    if (status === 'invalid' || status === 'out-of-range')
      return incompatible(`DSH ${host.version} 不在支持范围，请安装 ${supported}。`);
    if (!matches(node.version, policy.node) || !matches(node.version, node.required))
      return incompatible(`DSH 内置 Node ${node.version} 不满足 ${node.required}，请更新桌面版 DSH。`);

    function warn(entry) {
      warnings.push(entry);
      process.stderr.write(`PHAINON_DSH_DIAGNOSTIC ${JSON.stringify({
        phase: 'version-check', ...entry,
      })}\n`);
    }

    for (const name of Object.keys(lock.packages)) {
      diagnostic = { phase: 'version-check', code: 'package-read-failed', package: name };
      actualVersions[name] = fromInstall(`${name}/package.json`).version;
      if (actualVersions[name] !== host.version)
        return incompatible(`${name} ${actualVersions[name]} 与 DSH ${host.version} 不一致，请重装同一版本。`, name);
    }
    if (status === 'unverified') {
      warn({ code: 'version-unverified', package: host.name, actual: host.version,
        verified: policy.baseline, range: packageRange, rangeLabel });
    }

    const { package: subscription, previousVersion, version } = lock.pluginCatalog;
    const pluginVersions = versionWindow(semver, previousVersion, version, 'stable');
    const plugin = {
      available: false, version: null, minimum: previousVersion, catalogVersion: version,
      dshRange: null, compatible: false, error: null,
    };
    try {
      const packageBody = JSON.parse(readFileSync(join(desktopDir, 'node_modules', subscription, 'package.json'), 'utf8'));
      const declared = packageBody.version;
      plugin.version = typeof declared === 'string' && semver.valid(declared) === declared ? declared : null;
      const dshRange = packageBody.engines?.dsh;
      const nodeRange = packageBody.engines?.node;
      plugin.dshRange = typeof dshRange === 'string' ? semver.validRange(dshRange) : null;
      const pluginStatus = pluginVersions.status(plugin.version);
      if (packageBody.name !== subscription || pluginStatus === 'invalid' || pluginStatus === 'out-of-range') {
        plugin.error = `请在 DSH 安装订阅插件 ${version}。`;
      } else if (!plugin.dshRange || !matches(host.version, plugin.dshRange)) {
        const alternatives = lock.runtimes.map(row => row.baseline)
          .filter(v => plugin.dshRange && matches(v, plugin.dshRange));
        const upgrade = plugin.version === version ? '请检查插件安装。' : `请将插件升级至 ${version}。`;
        const keep = alternatives.length ? `保留当前插件可选择 DSH ${alternatives.join(' 或 ')}。` : '';
        plugin.error = `与 DSH ${host.version} 不兼容。${upgrade}${keep}`;
      } else if (typeof nodeRange !== 'string' || !matches(node.version, nodeRange)) {
        plugin.error = `插件不支持内置 Node ${node.version}，请检查桌面 DSH 版本。`;
      } else {
        fromDesktop.resolve(subscription);
        if (pluginStatus === 'unverified') {
          warn({ code: 'version-unverified', package: subscription, actual: plugin.version,
            verified: previousVersion, range: pluginVersions.range });
        }
      }
      plugin.available = plugin.compatible = !plugin.error;
    } catch (error) {
      const absent = ['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ENOENT'].includes(error.code);
      plugin.error = absent ? '订阅插件未安装' : '订阅插件读取失败，请在 DSH 中检查安装。';
      if (!absent) process.stderr.write(`subscription: ${error.code ?? error.name}\n`);
    }

    if (mode === 'probe') {
      process.stdout.write(JSON.stringify({core:actualVersions, verified, node, supported, range:packageRange,
        rangeLabel, compatibility:warnings.length ? 'unverified' : 'verified', warnings, plugin}) + '\n');
      return;
    }
    diagnostic = { phase: 'profile-init', code: 'profile-unavailable' };
    const {
      initProfile, loadLayeredEnv, loadOverlayPatches, loadProfileDirectory,
      readProfileManifest, writeProfileBundles,
    } = await import(pathToFileURL(fromInstall.resolve(appBoot)));
    const { runProfile } = await import(pathToFileURL(fromInstall.resolve('@deepseek-ai/dsh/profile-boot')));

    const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-sdk-app', '@deepseek-ai/dsh-experimental-auto-review'];
    initProfile(DSH_PROFILE_DIR, bundles);
    const installedProfile = readProfileManifest(DSH_PROFILE, DSH_PROFILE_DIR);
    if (JSON.stringify(installedProfile.dsh?.profile?.bundles) !== JSON.stringify(bundles)) {
      writeProfileBundles(DSH_PROFILE_DIR, installedProfile, bundles);
    }
    const profile = loadProfileDirectory(DSH_PROFILE, DSH_PROFILE_DIR, installAnchor);
    if (profile.skippedBundles.length) {
      throw new Error(profile.skippedBundles.map(({ packageName, reason }) => `${packageName}: ${reason}`).join('\n'));
    }

    if (process.env.PHAINON_DSH_REQUIRED_PROVIDER === 'phainon-standard-api') plugin.available = false;

    const desktopPatch = join(desktopDir, 'cordis.patch.yml');
    const providerPatches = existsSync(desktopPatch)
      ? selectProviderPatches(loadOverlayPatches(DSH_PROFILE, desktopPatch), { includeSubscription: plugin.available })
      : [];
    let subscriptionEntry = null;
    if (plugin.available) {
      subscriptionEntry = pathToFileURL(fromDesktop.resolve(subscription)).href;
      // 桌面订阅插件与所选 EXE 共用 schema；外部插件目录也可能解析到全局 CLI 的旧版。
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (context.parentURL === subscriptionEntry && specifier === '@deepseek-ai/schemastery') {
            return nextResolve(specifier, { ...context, parentURL: pathToFileURL(installAnchor).href });
          }
          return nextResolve(specifier, context);
        },
      });
      profile.patches.push({ insert: [{
        id: subscriptionId,
        name: subscriptionEntry,
        config: subscriptionConfig(),
      }] });
    }
    profile.patches.push(...providerPatches.map(patch => patch.id !== subscriptionId ? patch : {
      ...patch,
      name: subscriptionEntry,
      ...(Object.hasOwn(patch, 'config') ? { config: subscriptionConfig(patch.config) } : {}),
    }));

    // 调用方的 llm-pi-ai 叠加行在内存中与桌面配置合并，避免整行覆盖或复制认证值。
    const remainingPatchFiles = [];
    let overlayProviders = null;
    for (const file of patchFiles) {
      const rows = loadOverlayPatches(DSH_PROFILE, file);
      let hasPiAi = false;
      for (const row of rows) {
        if (row.insert) {
          const regular = [];
          for (const entry of row.insert) {
            if (entry.id !== 'llm-pi-ai') {
              regular.push(entry);
              continue;
            }
            hasPiAi = true;
            const providers = entry.config?.providers;
            if (!providers || typeof providers !== 'object' || Array.isArray(providers)) {
              throw new Error('llm-pi-ai 叠加配置缺少 providers 对象。');
            }
            overlayProviders = { ...(overlayProviders ?? {}), ...providers };
          }
          if (regular.length) profile.patches.push({ ...row, insert: regular });
          continue;
        }
        if (row.id === 'llm-pi-ai') {
          hasPiAi = true;
          const providers = row.config?.providers;
          if (!providers || typeof providers !== 'object' || Array.isArray(providers)) {
            throw new Error('llm-pi-ai 叠加配置缺少 providers 对象。');
          }
          overlayProviders = { ...(overlayProviders ?? {}), ...providers };
          continue;
        }
        profile.patches.push(row);
      }
      if (!hasPiAi) remainingPatchFiles.push(file);
    }
    if (overlayProviders) {
      let target = null;
      for (const row of profile.patches) {
        if (!row.insert && row.id === 'llm-pi-ai') target = row;
      }
      if (target) {
        target.config = mergePiAiConfig(target.config, overlayProviders);
      } else {
        profile.patches.push({ id: 'llm-pi-ai', config: { providers: overlayProviders } });
      }
    }

    const sdkLayer = profile.layers.find(({ packageName }) => packageName === '@deepseek-ai/dsh-sdk-app');
    const sdkServer = sdkLayer?.patches.flatMap(({ insert }) => insert ?? [])
      .find(({ id }) => id === 'sdk-jsonrpc-server');
    if (!sdkServer) throw new Error('DSH SDK bundle 缺少 sdk-jsonrpc-server 插入行。');
    const disabled = new Set(['mcp-manager', 'tool-cordis', 'cordis-host-runner']);
    for (const entry of sdkLayer.patches.flatMap(row => row.insert ?? [])) {
      if (disabled.has(entry.id)) entry.disabled = true;
    }
    sdkServer.name = new URL('./plugins/phainon-sdk-control/index.mjs', import.meta.url).href;
    if (mode === 'models' || mode === 'dialogue') {
      profile.patches.push({ id: sdkServer.id, disabled: true });
    }

    diagnostic = { phase: 'runtime-boot', code: 'boot-failed' };
    timing('startup');
    const { ctx, shutdown } = await runProfile({
      environment: loadLayeredEnv(DSH_PROFILE),
      profile: DSH_PROFILE,
      args: [],
      patchFiles: [profilePatch, ...remainingPatchFiles],
      resolvedProfile: { installAnchor, profile },
    });

    await ctx.loader.await();
    timing('registration');
    const providers = ctx.llm.listProviders();
    const permissions = new Set(ctx.permissionPresets.catalog().options.map(({ value }) => value));
    const missingPermissions = ['read-only', 'workspace-write', 'danger-full-access', 'auto']
      .filter(value => !permissions.has(value));
    if (missingPermissions.length) {
      let cleanup = null;
      try { await shutdown.shutdown(1); } catch (error) { cleanup = error; }
      const suffix = cleanup ? `（关闭 DSH 失败：${safeError(cleanup)}）` : '';
      throw new Error(`桌面 DSH 未注册原生权限预设：${missingPermissions.join('、')}${suffix}`);
    }

    const requiredProvider = (process.env.PHAINON_DSH_REQUIRED_PROVIDER ?? '').trim();
    const requiredModel = (process.env.PHAINON_DSH_REQUIRED_MODEL ?? '').trim();
    if (mode === 'serve' && requiredProvider && requiredProvider !== 'deepseek-official'
        && !providers.some(({ id }) => id === requiredProvider)) {
      const expected = new Set(lock.pluginCatalog?.providers ?? []);
      const pluginRoute = expected.has(requiredProvider);
      let cleanup = null;
      try { await shutdown.shutdown(1); } catch (error) { cleanup = error; }
      diagnostic = {
        phase: 'route-check',
        code: pluginRoute && !plugin.available ? 'plugin-unavailable' : 'provider-unregistered',
        provider: safeId(requiredProvider), model: safeId(requiredModel),
      };
      if (pluginRoute) {
        diagnostic.package = subscription;
        diagnostic.expected = pluginVersions.range;
        diagnostic.actual = plugin.version ?? undefined;
      }
      const hint = pluginRoute && !plugin.available ? `；${plugin.error ?? '订阅插件不可用'}` : '';
      const suffix = cleanup ? `（关闭 DSH 失败：${safeError(cleanup)}）` : '';
      throw new Error(`所选执行线路 ${requiredProvider} 未在桌面 DSH 注册${hint}${suffix}`);
    }

    if (mode === 'dialogue') {
      diagnostic = { phase: 'dialogue-bridge', code: 'dialogue-bridge-failed' };
      const { serveDialogue } = await import('./dialogue-bridge.mjs');
      try {
        await serveDialogue(ctx.llm, plugin, lock.pluginCatalog.providers);
      } finally {
        await shutdown.shutdown(0);
      }
    } else if (mode === 'models') {
      diagnostic = { phase: 'model-catalog', code: 'catalog-failed' };
      try {
        const configurableResult = readConfigurableProviders(
          typeof ctx.llm.listConfigurableProviders === 'function'
            ? () => ctx.llm.listConfigurableProviders() : () => [],
        );
        const configurable = configurableResult.providers;
        const catalogError = configurableResult.catalogError;
        const expected = Array.isArray(lock.pluginCatalog?.providers) ? lock.pluginCatalog.providers : [];
        const entries = mergeCatalogEntries({
          native: providers, configurable, expected,
          catalogVersion: lock.pluginCatalog?.version ?? null,
        });
        const catalog = await listCatalog(entries, id => ctx.llm.listModels(id), 8000,
          process.env.PHAINON_CATALOG_PROVIDER || 'codex-chatgpt');
        timing('catalog');
        process.stdout.write(`${JSON.stringify({
          schema: 2, providers: catalog, plugin,
          ...(catalogError ? { catalogError } : {}),
        })}\n`);
      } finally {
        await shutdown.shutdown(0);
        timing('shutdown');
      }
    } else if (mode !== 'serve') {
      try { await shutdown.shutdown(1); } catch { /* 主错误为未知模式 */ }
      throw new Error(`未知 DSH 启动模式：${mode}`);
    }
  } catch (error) {
    if (diagnostic.code === 'package-read-failed' &&
        ['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ENOENT'].includes(error?.code)) {
      diagnostic.code = 'package-missing';
    }
    if (['EACCES', 'EPERM'].includes(error?.code) && error.syscall === 'open') {
      diagnostic.ioError = error.code;
      diagnostic.operation = error.syscall;
    }
    process.stderr.write(`PHAINON_DSH_DIAGNOSTIC ${JSON.stringify(diagnostic)}\n`);
    throw error;
  }
}

const invoked = process.argv[1]
  ? pathToFileURL(process.argv[1]).href === import.meta.url
  : false;
if (invoked) {
  const [mode, ...patchFiles] = process.argv.slice(2);
  run(mode, patchFiles).catch(error => {
    setImmediate(() => { throw error; });
  });
}
