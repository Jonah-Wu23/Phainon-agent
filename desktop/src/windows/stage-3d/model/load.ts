import PmxWorker from './pmx.worker?worker&inline';
import * as THREE from 'three';
import { MMDLoader } from 'three/addons/loaders/MMDLoader.js';
import { ModelTextures } from './textures';
import { ModelMorphs } from './morphs';
import type { AttributePacket, MeshBuilder, MmdGeometry, ModelPacket, WorkerReply } from './protocol';

export interface LoadedModel {
  mesh: THREE.SkinnedMesh;
  morphs: ModelMorphs;
  dispose(): void;
}

let nextLoadId = 0;

function parseInWorker(url: string, id: number, signal: AbortSignal, progress: (fraction: number) => void) {
  return new Promise<ModelPacket>((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new PmxWorker();
    function stop() {
      worker.terminate();
      signal.removeEventListener('abort', abort);
    }
    function abort() {
      stop();
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = event => {
      stop();
      reject(new Error(event.message));
    };
    worker.onmessageerror = () => {
      stop();
      reject(new Error('PMX Worker 数据传输失败'));
    };
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const receivedAt = performance.now();
      const message = event.data;
      if (message.kind === 'progress') progress(message.fraction);
      else if (message.kind === 'error') {
        stop();
        const error = new Error(message.message);
        error.stack = message.stack;
        reject(error);
      } else {
        performance.measure('easel:pmx:worker-unpack', { start: receivedAt,
          detail: { id, transferMs: performance.timeOrigin + receivedAt - message.sentAt } });
        stop();
        resolve(message.model);
      }
    };
    worker.postMessage({ url });
  });
}

function unpack(packet: ModelPacket): MmdGeometry {
  const geometry = new THREE.BufferGeometry() as MmdGeometry;
  function attribute(value: AttributePacket) {
    const result = new THREE.BufferAttribute(value.array, value.itemSize, value.normalized);
    result.name = value.name;
    return result;
  }
  for (const [name, value] of Object.entries(packet.attributes)) {
    geometry.setAttribute(name, attribute(value));
  }
  geometry.setIndex(attribute(packet.index));
  geometry.groups = packet.groups;
  geometry.bones = packet.bones;
  geometry.userData = packet.userData;
  geometry.boundingSphere = new THREE.Sphere(
    new THREE.Vector3().fromArray(packet.sphere.center), packet.sphere.radius,
  );
  return geometry;
}

export async function loadModel(
  url: string,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
): Promise<LoadedModel> {
  return loadModelWithId(url, signal, onProgress, ++nextLoadId);
}

// 跨场景 Worker 的加载编号由调用方分配。
export async function loadModelWithId(
  url: string,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
  id: number,
): Promise<LoadedModel> {
  signal.throwIfAborted();
  url = new URL(url, globalThis.location.href).href;
  const realm = typeof document === 'undefined' ? 'worker' : 'window';
  performance.mark('easel:pmx:start', { detail: { id, url, realm } });
  let fraction = 0;
  function progress(value: number) {
    fraction = Math.max(fraction, Math.min(1, value));
    onProgress(fraction);
  }
  progress(0);
  const packet = await parseInWorker(url, id, signal, progress);
  signal.throwIfAborted();
  performance.mark('easel:pmx:worker-ready', { detail: { id, realm, ...packet.source, ...packet.timings } });
  const resourcePath = new URL('.', packet.source.url).href;
  const controller = new AbortController();
  const manager = new THREE.LoadingManager();
  const textures = new ModelTextures(manager, id, controller.signal, error => controller.abort(error));
  manager.addHandler(/.*/, textures);
  manager.setURLModifier(path => {
    if (path.startsWith('data:')) return path;
    return new URL(path, resourcePath).href;
  });
  const restoreAt = performance.now();
  const geometry = unpack(packet);
  performance.measure('easel:pmx:geometry-restore', { start: restoreAt, detail: { id } });
  let mesh: THREE.SkinnedMesh | undefined;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener('abort', abort);
    controller.abort();
    textures.dispose();
    geometry.dispose();
    if (mesh) {
      mesh.removeFromParent();
      mesh.skeleton.dispose();
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) material.dispose();
    }
  };
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    const texturesAt = performance.now();
    const loaded = new Promise<void>((resolve, reject) => {
      const aborted = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', aborted, { once: true });
      manager.onLoad = () => {
        controller.signal.removeEventListener('abort', aborted);
        resolve();
      };
      manager.onError = path => {
        controller.abort(new Error('PMX 贴图加载失败：' + path));
      };
      manager.onProgress = (_path, done, total) => {
        if (!controller.signal.aborted) progress(0.65 + done / total * 0.34);
      };
      // 构建期间先登记一个项目，避免内嵌贴图先完成导致提前返回。
      manager.itemStart(url);
      const loader = new MMDLoader(manager);
      const builder = loader.meshBuilder as MeshBuilder;
      builder.geometryBuilder.build = () => geometry;
      textures.prepare(builder.materialBuilder, geometry);
      const started = performance.now();
      mesh = builder.build(packet.data, resourcePath);
      const build = performance.measure('easel:pmx:mesh-build', { start: started, detail: { id } });
      mesh.userData.pmxLoad = { ...packet.timings, meshMs: build.duration, worker: true };
      manager.itemEnd(url);
    });
    await loaded;
    textures.stop();
    performance.measure('easel:pmx:textures', { start: texturesAt, detail: { id, count: textures.textures.size } });
    signal.throwIfAborted();
    if (!mesh) throw new Error('PMX 网格未创建');
    progress(1);
    performance.mark('easel:pmx:end', { detail: { id, realm } });
    return { mesh, morphs: new ModelMorphs(mesh, packet.data.morphs, packet.morphs), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
