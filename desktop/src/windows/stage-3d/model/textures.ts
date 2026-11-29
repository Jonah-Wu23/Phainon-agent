import TextureWorker from './texture.worker?worker&inline';
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, Loader, Texture, type BufferGeometry, type LoadingManager } from 'three';
import type { MaterialBuilder, MmdTexture, TextureReady, TextureReply, TextureRequest } from './protocol';

export class ModelTextures extends Loader<Texture> {
  readonly textures = new Set<MmdTexture>();
  private readonly groups = new WeakMap<MmdTexture, number[]>();
  private readonly pending = new Map<number, { resolve(result: TextureReady): void; reject(error: unknown): void }>();
  private worker?: Worker;
  private nextRequestId = 0;
  private toon = false;

  constructor(
    manager: LoadingManager,
    private readonly loadId: number,
    private readonly signal: AbortSignal,
    private readonly fail: (error: unknown) => void,
  ) {
    super(manager);
  }

  prepare(builder: MaterialBuilder, geometry: BufferGeometry) {
    const index = geometry.getIndex();
    if (!index) throw new Error('PMX 贴图缺少几何索引');
    const worker = this.worker = new TextureWorker();
    worker.onerror = event => this.fail(event.error ?? new Error(event.message));
    worker.onmessageerror = () => this.fail(new Error('PMX 贴图 Worker 数据传输失败'));
    worker.onmessage = ({ data }: MessageEvent<TextureReply>) => {
      const request = this.pending.get(data.id);
      this.pending.delete(data.id);
      if (data.kind === 'error') {
        const error = new Error(data.message);
        error.stack = data.stack;
        request?.reject(error);
      } else {
        request?.resolve(data);
      }
    };
    worker.postMessage({ kind: 'geometry', uv: geometry.getAttribute('uv').array,
      index: index.array, groups: geometry.groups } satisfies TextureRequest);

    const textures = this;
    const load = builder._loadTexture;
    builder._loadTexture = function (...args) {
      textures.toon = args[2]?.isToonTexture === true;
      try {
        return load.apply(this, args);
      } finally {
        textures.toon = false;
      }
    };
    builder._getRotatedImage = image => image;
    builder._checkImageTransparency = (texture, _geometry, group) => {
      const groups = this.groups.get(texture);
      if (groups) groups.push(group);
      else this.groups.set(texture, [group]);
    };
  }

  override load(
    url: string,
    onLoad: (texture: Texture) => void,
    _onProgress?: (event: ProgressEvent) => void,
    onError?: (error: unknown) => void,
  ): Texture {
    url = this.manager.resolveURL(url);
    const tga = new URL(url).pathname.toLowerCase().endsWith('.tga');
    const toon = this.toon;
    const texture: MmdTexture = new DataTexture();
    texture.magFilter = LinearFilter;
    this.textures.add(texture);
    this.manager.itemStart(url);
    const started = performance.now();
    const id = ++this.nextRequestId;
    // Three 在同一次构建中登记材质分组，登记完毕再交给 Worker。
    void Promise.resolve().then(() => this.decode({ kind: 'decode', id, url, tga, toon,
      alphaGroups: this.groups.get(texture) ?? [] })).then(({ image, transparent, timings }) => {
      this.signal.throwIfAborted();
      this.measure('texture-fetch-decode', started, url, timings);
      const applyAt = performance.now();
      texture.image = image;
      if (transparent) texture.transparent = true;
      texture.generateMipmaps = true;
      texture.minFilter = LinearMipmapLinearFilter;
      onLoad(texture);
      texture.needsUpdate = true;
      this.measure('texture-apply', applyAt, url);
    }).catch((error: unknown) => {
      this.fail(error);
      onError?.(error);
      this.manager.itemError(url);
    }).finally(() => this.manager.itemEnd(url));
    return texture;
  }

  private measure(stage: string, start: number, url: string, timings?: TextureReady['timings']) {
    performance.measure('easel:pmx:' + stage, { start,
      detail: { id: this.loadId, texture: url.startsWith('data:') ? 'embedded' : url, ...timings } });
  }

  private decode(request: Extract<TextureRequest, { kind: 'decode' }>) {
    this.signal.throwIfAborted();
    return new Promise<TextureReady>((resolve, reject) => {
      this.worker!.postMessage(request);
      this.pending.set(request.id, { resolve, reject });
    });
  }

  stop() {
    this.worker?.terminate();
    this.worker = undefined;
    for (const { reject } of this.pending.values()) reject(this.signal.reason);
    this.pending.clear();
  }

  dispose() {
    this.stop();
    for (const texture of this.textures) {
      delete texture.readyCallbacks;
      texture.dispose();
      texture.image = null;
    }
    this.textures.clear();
  }
}
