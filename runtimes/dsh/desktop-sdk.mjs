import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  isProviderId, listCatalog, mergeCatalogEntries, mergePiAiConfig, readConfigurableProviders,
  safeError, safeId,
  selectProviderPatches, subscriptionConfig,
} from './desktop-sdk-catalog.mjs';
import {
  compareDshVersions, dshRangeLabel, dshVersionStatus, dshVersionWarning,
  parseDshVersion,
} from './desktop-sdk-version.mjs';

export {
  compareDshVersions, dshRangeLabel, dshVersionStatus, dshVersionWarning, isProviderId,
  listCatalog, mergeCatalogEntries, mergePiAiConfig, parseDshVersion, readConfigurableProviders,
  safeError, selectProviderPatches, subscriptionConfig,
};

const subscription = '@eddyskywalker/dsh-chatgpt-subscription';
const subscriptionId = 'dsh-chatgpt-subscription';
const appBoot = '@deepseek-ai/dsh-app-boot';
const profilePatch = fileURLToPath(new URL('./profiles/phainon-sdk/cordis.patch.yml', import.meta.url));

export async function run(mode = 'serve', patchFiles = []) {
  const { DSH_HOME, DSH_INSTALL_DIR, DSH_PROFILE, DSH_PROFILE_DIR } = process.env;
  let diagnostic = { phase: 'version-check', code: 'version-mismatch' };
  const warnings = [];
  try {
    const installAnchor = join(DSH_INSTALL_DIR, 'package.json');
    const fromInstall = createRequire(installAnchor);
    const desktopDir = join(DSH_HOME, 'profiles', 'desktop');
    const fromDesktop = createRequire(join(desktopDir, 'package.json'));
    const lock = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
    diagnostic = { phase: 'version-check', code: 'package-missing', package: appBoot };
    const { gte } = createRequire(fromInstall.resolve(`${appBoot}/package.json`))('semver');
    const packageRange = typeof lock.packageRange === 'string' ? lock.packageRange : '';
    if (!packageRange) throw new Error('DSH 清单缺少核心包支持范围');
    const rangeLabel = dshRangeLabel(packageRange);
    const rangeText = rangeLabel ? `${rangeLabel}（${packageRange}）` : packageRange;
    const actualVersions = {};

    function warn(entry) {
      warnings.push(entry);
      process.stderr.write(`PHAINON_DSH_DIAGNOSTIC ${JSON.stringify({
        phase: 'version-check', ...entry,
      })}\n`);
    }

    function checkVersion(name, verified, loadVersion) {
      diagnostic = {
        phase: 'version-check', code: 'version-mismatch', package: name,
        expected: packageRange, verified, ...(rangeLabel ? { rangeLabel } : {}),
      };
      let actual;
      try {
        actual = loadVersion();
      } catch (error) {
        if (['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'ENOENT'].includes(error.code)) {
          diagnostic.code = 'package-missing';
        }
        throw error;
      }
      actualVersions[name] = actual;
      diagnostic.actual = parseDshVersion(actual) ? actual.trim() : undefined;
      const status = dshVersionStatus(actual, verified, packageRange);
      if (status === 'invalid') {
        throw new Error(`${name}：本机安装 ${actual} 不是可识别的语义化版本（支持 ${rangeText}）`);
      }
      if (status === 'out-of-range') {
        throw new Error(`${name}：本机安装 ${actual} 不在支持范围（仅支持 ${rangeText}）`);
      }
      if (status === 'too-old') {
        throw new Error(`${name}：本机安装 ${actual} 低于已验证基线 ${verified}（支持 ${rangeText}）`);
      }
      if (status === 'unverified') {
        const warning = dshVersionWarning(name, actual, verified, packageRange, rangeLabel);
        if (warning) warn(warning);
      }
    }

    for (const [name, expected] of Object.entries(lock.packages)) {
      checkVersion(name, expected, () => fromInstall(`${name}/package.json`).version);
    }

    const minimumPlugin = lock.minimumPackages?.[subscription] ?? null;
    const plugin = {
      available: false, version: null, minimum: minimumPlugin,
      catalogVersion: lock.pluginCatalog?.version ?? null,
      dshRange: null, compatible: false, error: null,
    };
    try {
      const packageBody = JSON.parse(readFileSync(join(desktopDir, 'node_modules', subscription, 'package.json'), 'utf8'));
      plugin.version = typeof packageBody.version === 'string' ? packageBody.version : null;
      plugin.dshRange = typeof packageBody.engines?.dsh === 'string' ? packageBody.engines.dsh : null;
      plugin.compatible = plugin.version !== null && (!minimumPlugin || gte(plugin.version, minimumPlugin));
      plugin.available = plugin.compatible;
      if (!plugin.compatible) {
        plugin.error = `订阅插件 ${plugin.version ?? '版本未知'} 低于本轮基线 ${minimumPlugin ?? '未声明'}`;
      }
    } catch (error) {
      plugin.error = ['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ENOENT'].includes(error.code)
        ? '订阅插件未安装'
        : `订阅插件版本读取失败：${safeError(error)}`;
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

    // 探针只校验版本、桌面 profile 与插件状态，不启动插件运行时不加载任何账号。
    if (mode === 'probe') {
      process.stdout.write(`${JSON.stringify({
        core: actualVersions,
        verified: lock.packages,
        range: packageRange,
        ...(rangeLabel ? { rangeLabel } : {}),
        compatibility: warnings.length ? 'unverified' : 'verified',
        warnings,
        plugin,
      })}\n`);
      return;
    }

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
      ...(patch.name === subscription || (typeof patch.name === 'string' && patch.name.startsWith(`${subscription}/`))
        ? { name: subscriptionEntry } : {}),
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
    sdkServer.name = new URL('./plugins/phainon-sdk-control/index.mjs', import.meta.url).href;
    if (mode === 'models' || mode === 'dialogue') {
      profile.patches.push({ id: sdkServer.id, disabled: true });
    }

    diagnostic = { phase: 'runtime-boot', code: 'boot-failed' };
    const { ctx, shutdown } = await runProfile({
      environment: loadLayeredEnv(DSH_PROFILE),
      profile: DSH_PROFILE,
      args: [],
      patchFiles: [profilePatch, ...remainingPatchFiles],
      resolvedProfile: { installAnchor, profile },
    });

    await ctx.loader.await();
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
        diagnostic.expected = plugin.minimum ?? undefined;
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
        await serveDialogue(ctx.llm);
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
        const catalog = await listCatalog(entries, id => ctx.llm.listModels(id));
        process.stdout.write(`${JSON.stringify({
          schema: 2, providers: catalog, plugin,
          ...(catalogError ? { catalogError } : {}),
        })}\n`);
      } finally {
        await shutdown.shutdown(0);
      }
    } else if (mode !== 'serve') {
      try { await shutdown.shutdown(1); } catch { /* 主错误为未知模式 */ }
      throw new Error(`未知 DSH 启动模式：${mode}`);
    }
  } catch (error) {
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
