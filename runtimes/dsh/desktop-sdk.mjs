import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [mode, ...patchFiles] = process.argv.slice(2);
const { DSH_HOME, DSH_INSTALL_DIR, DSH_PROFILE, DSH_PROFILE_DIR } = process.env;
const subscription = '@eddyskywalker/dsh-chatgpt-subscription';
const subscriptionId = 'dsh-chatgpt-subscription';
const appBoot = '@deepseek-ai/dsh-app-boot';
const profilePatch = fileURLToPath(new URL('./profiles/phainon-sdk/cordis.patch.yml', import.meta.url));

// 透传 Provider 配置及 Loader 表达式，预设同步由独立 profile 管理。
function subscriptionConfig(config) {
  return typeof config?.__jsExpr === 'string'
    ? { __jsExpr: `({...(${config.__jsExpr}), syncAgentPresets: false})` }
    : { ...config, syncAgentPresets: false };
}

let diagnostic = { phase: 'version-check', code: 'version-mismatch' };
try {
  const installAnchor = join(DSH_INSTALL_DIR, 'package.json');
  const fromInstall = createRequire(installAnchor);
  const desktopDir = join(DSH_HOME, 'profiles', 'desktop');
  const fromDesktop = createRequire(join(desktopDir, 'package.json'));
  const lock = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  diagnostic = { phase: 'version-check', code: 'package-missing', package: appBoot };
  const { gte, valid } = createRequire(fromInstall.resolve(`${appBoot}/package.json`))('semver');

  function checkVersion(name, wanted, loadVersion, isMinimum = false) {
    const expected = valid(wanted) ?? undefined;
    diagnostic = { phase: 'version-check', code: 'version-mismatch', package: name, expected };
    let actual;
    try {
      actual = loadVersion();
    } catch (error) {
      if (['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'ENOENT'].includes(error.code)) {
        diagnostic.code = 'package-missing';
      }
      throw error;
    }
    diagnostic.actual = valid(actual) ?? undefined;
    if (isMinimum ? !gte(actual, wanted) : actual !== wanted) {
      throw new Error(`${name}：要求${isMinimum ? '至少' : ''} ${wanted}，本机安装 ${actual}`);
    }
  }

  for (const [name, expected] of Object.entries(lock.packages)) {
    checkVersion(name, expected, () => fromInstall(`${name}/package.json`).version);
  }
  for (const [name, minimum] of Object.entries(lock.minimumPackages)) {
    checkVersion(name, minimum, () => fromDesktop(join(desktopDir, 'node_modules', name, 'package.json')).version, true);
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

  const providerIds = new Set(['llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', subscriptionId]);
  const desktopPatch = join(desktopDir, 'cordis.patch.yml');
  const providerPatches = existsSync(desktopPatch)
    ? loadOverlayPatches(DSH_PROFILE, desktopPatch).filter(patch => providerIds.has(patch.id) && !patch.insert)
    : [];
  const subscriptionEntry = pathToFileURL(fromDesktop.resolve(subscription)).href;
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
  }] }, ...providerPatches.map(patch => patch.id !== subscriptionId ? patch : {
    ...patch,
    ...(patch.name === subscription ? { name: subscriptionEntry } : {}),
    ...(Object.hasOwn(patch, 'config') ? { config: subscriptionConfig(patch.config) } : {}),
  }));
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
    patchFiles: [profilePatch, ...patchFiles],
    resolvedProfile: { installAnchor, profile },
  });

  await ctx.loader.await();
  const providers = ctx.llm.listProviders();
  const permissions = new Set(ctx.permissionPresets.catalog().options.map(({ value }) => value));
  const missingPermissions = ['read-only', 'workspace-write', 'danger-full-access', 'auto']
    .filter(value => !permissions.has(value));
  const hasCodex = providers.some(({ id }) => id === 'codex-chatgpt');
  if (!hasCodex || missingPermissions.length) {
    await shutdown.shutdown(1);
    const missing = [...(hasCodex ? [] : ['codex-chatgpt']), ...missingPermissions];
    throw new Error(`phainon-sdk 启动后缺少注册项：${missing.join('、')}`);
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
      const catalog = await Promise.all(providers.map(async ({ id }) => ({
        provider: id,
        models: (await ctx.llm.listModels(id)).map(model => model.id),
      })));
      process.stdout.write(`${JSON.stringify(catalog)}\n`);
    } finally {
      await shutdown.shutdown(0);
    }
  }
} catch (error) {
  if (['EACCES', 'EPERM'].includes(error?.code) && error.syscall === 'open') {
    diagnostic.ioError = error.code;
    diagnostic.operation = error.syscall;
  }
  process.stderr.write(`PHAINON_DSH_DIAGNOSTIC ${JSON.stringify(diagnostic)}\n`);
  throw error;
}
