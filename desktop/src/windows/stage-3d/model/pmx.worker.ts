import { MMDLoader } from 'three/addons/loaders/MMDLoader.js';
import { MMDParser } from 'three/addons/libs/mmdparser.module.js';
import type { BufferAttribute } from 'three';
import type { AttributePacket, MeshBuilder, ModelPacket, MorphPacket, PmxData, WorkerReply } from './protocol';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<{ url: string }>) => void) | null;
  postMessage(message: WorkerReply, transfer?: Transferable[]): void;
};

async function readModel(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('PMX 请求失败：' + response.status + ' ' + url);
  const sourceUrl = response.url || url;
  const total = Number(response.headers.get('content-length'));
  if (!response.body || !total) return { url: sourceUrl, buffer: await response.arrayBuffer() };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    scope.postMessage({ kind: 'progress', fraction: Math.min(loaded / total, 1) * 0.4 });
  }
  const buffer = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { url: sourceUrl, buffer: buffer.buffer };
}

scope.onmessage = (event) => {
  void build(event.data.url).catch((error: unknown) => {
    const cause = error instanceof Error ? error : new Error(String(error));
    scope.postMessage({ kind: 'error', message: cause.message, stack: cause.stack });
  });
};

function packMorph({ type, elements }: PmxData['morphs'][number]): MorphPacket | null {
  if (type !== 0 && type !== 1) return null;
  const indices = new Uint32Array(elements.length);
  const values = new Float32Array(elements.length * (type === 1 ? 3 : 1));
  if (type === 1) {
    for (const [i, element] of (elements as { index: number; position: number[] }[]).entries()) {
      indices[i] = element.index;
      values.set(element.position, i * 3);
    }
  } else {
    for (const [i, element] of (elements as { index: number; ratio: number }[]).entries()) {
      indices[i] = element.index;
      values[i] = element.ratio;
    }
  }
  return { kind: type === 1 ? 'vertex' : 'group', indices, values };
}

async function build(url: string) {
  const readAt = performance.now();
  const { url: sourceUrl, buffer } = await readModel(url);
  const started = performance.now();
  const data = new MMDParser.Parser().parsePmx(buffer, true);
  const parsed = performance.now();
  scope.postMessage({ kind: 'progress', fraction: 0.55 });
  const builder = new MMDLoader().meshBuilder as MeshBuilder;
  // 保留组 Morph 索引供材质加载器检查透明度，跳过 Three 的稠密顶点目标。
  const geometry = builder.geometryBuilder.build({ ...data, metadata: { ...data.metadata, morphCount: 0 } });
  const morphs = data.morphs.map(packMorph);
  const built = performance.now();
  const transfers = new Set<ArrayBuffer>();
  for (const morph of morphs) if (morph) {
    transfers.add(morph.indices.buffer as ArrayBuffer);
    transfers.add(morph.values.buffer as ArrayBuffer);
  }
  function pack(attribute: BufferAttribute): AttributePacket {
    transfers.add(attribute.array.buffer as ArrayBuffer);
    return {
      array: attribute.array,
      itemSize: attribute.itemSize,
      normalized: attribute.normalized,
      name: attribute.name,
    };
  }
  if (!geometry.index || !geometry.boundingSphere) throw new Error('PMX 几何缺少索引或边界');
  const model: ModelPacket = {
    source: { url: sourceUrl, bytes: buffer.byteLength,
      vertices: geometry.getAttribute('position').count, bones: geometry.bones.length },
    data: {
      metadata: data.metadata,
      materials: data.materials,
      textures: data.textures.map(path => path.replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/')),
      morphs: data.morphs.map(morph => ({
        name: morph.name,
        type: morph.type,
        elements: morph.type === 0 || morph.type === 8 ? morph.elements : [],
      })),
    },
    attributes: Object.fromEntries(Object.entries(geometry.attributes).map(([name, attr]) => [
      name, pack(attr as BufferAttribute),
    ])),
    index: pack(geometry.index),
    morphs,
    groups: geometry.groups,
    bones: geometry.bones,
    userData: geometry.userData,
    sphere: {
      center: geometry.boundingSphere.center.toArray(),
      radius: geometry.boundingSphere.radius,
    },
    timings: { fetchMs: started - readAt, parseMs: parsed - started, geometryMs: built - parsed },
  };
  scope.postMessage({ kind: 'ready', model, sentAt: performance.timeOrigin + performance.now() }, [...transfers]);
}
