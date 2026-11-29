import ammoFactory from 'three/addons/libs/ammo.wasm.js';
import { assetUrl } from '../../main/avatar-paint';

type AmmoRuntime = { btVector3: unknown; destroy: unknown };
type AmmoFactory = (options: AmmoOptions) => Promise<AmmoRuntime>;
interface AmmoOptions {
  locateFile(path: string): string;
  instantiateWasm(imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void): object;
  onAbort(reason: unknown): void;
}

const scope = globalThis as typeof globalThis & { Ammo?: AmmoRuntime };
let pending: Promise<void> | undefined;

function isRuntime(value: unknown): value is AmmoRuntime {
  return typeof value === 'object' && value !== null
    && typeof (value as AmmoRuntime).btVector3 === 'function'
    && typeof (value as AmmoRuntime).destroy === 'function';
}

async function compileWasm(url: string) {
  const start = performance.now();
  const module = await WebAssembly.compileStreaming(fetch(url).then(response => {
    if (!response.ok) throw new Error('Ammo WASM 请求失败：' + response.status + ' ' + url);
    return response;
  }));
  performance.measure('easel:stage:ammo-wasm-compile', { start, detail: { url } });
  return module;
}

async function initialize() {
  const start = performance.now();
  const wasmUrl = assetUrl('phainon-asset://localhost/bundled/vendor/ammo.wasm.wasm');
  if (!wasmUrl) throw new Error('Ammo WASM 素材地址无效');
  if (typeof ammoFactory !== 'function') throw new Error('Ammo 工厂函数未加载');
  const factory = ammoFactory as AmmoFactory;
  const module = await compileWasm(wasmUrl);
  const instantiateAt = performance.now();
  const runtime = await new Promise<AmmoRuntime>((resolve, reject) => {
    // Three 附带的 Ammo 工厂通过 this.Ammo 发布运行时。
    void factory.call(scope, {
      locateFile: () => wasmUrl,
      // 接管实例化，确保网络、CSP 或实例化失败会拒绝等待中的 Promise。
      instantiateWasm(imports, receive) {
        void WebAssembly.instantiate(module, imports).then(receive).catch(reject);
        return {};
      },
      onAbort: reason => reject(new Error('Ammo WASM 初始化中止', { cause: reason })),
    }).then(resolve, reject);
  });
  if (!isRuntime(runtime)) throw new Error('Ammo WASM 运行时初始化失败');
  scope.Ammo = runtime;
  performance.measure('easel:stage:ammo-instantiate', { start: instantiateAt });
  performance.measure('easel:stage:ammo-runtime', { start, detail: { realm: typeof document === 'undefined' ? 'worker' : 'window' } });
}

// 各线程各自共享 Ammo；取消只结束当前调用的等待。
export async function ensureAmmoLoaded(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (isRuntime(scope.Ammo)) return;
  const loading = pending ??= initialize().catch(error => {
    pending = undefined;
    throw error;
  });
  if (!signal) return loading;
  let abort: () => void;
  return new Promise<void>((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void loading.then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', abort));
}
