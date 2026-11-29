import { BufferAttribute, BufferGeometry, Texture } from 'three';
import { MMDLoader } from 'three/addons/loaders/MMDLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import type { MeshBuilder, MmdTexture, TexturePixels, TextureReply, TextureRequest } from './protocol';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<TextureRequest>) => void) | null;
  postMessage(message: TextureReply, transfer?: Transferable[]): void;
};
const materialBuilder = (new MMDLoader().meshBuilder as MeshBuilder).materialBuilder;
const geometry = new BufferGeometry();

function context(width: number, height: number) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建贴图像素处理画布');
  return ctx;
}

function imageData({ data, width, height }: TexturePixels) {
  return new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height);
}

function readPixels(image: ImageBitmap) {
  const ctx = context(image.width, image.height);
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, image.width, image.height);
}

function rotateToon(image: ImageBitmap | TexturePixels) {
  const { width, height } = image;
  const ctx = context(width, height);
  ctx.translate(width / 2, height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.translate(-width / 2, -height / 2);
  if (image instanceof ImageBitmap) {
    ctx.drawImage(image, 0, 0);
  } else {
    const source = context(width, height);
    source.putImageData(imageData(image), 0, 0);
    ctx.drawImage(source.canvas, 0, 0);
  }
  return ctx.getImageData(0, 0, width, height);
}

function isTransparent(image: TexturePixels, groups: number[]) {
  if (!groups.length) return false;
  // 给 Three 传入像素，复用原有的 UV 分组和透明度判定。
  const texture = new Texture() as MmdTexture;
  texture.image = image;
  const callbacks: NonNullable<MmdTexture['readyCallbacks']> = [];
  texture.readyCallbacks = callbacks;
  for (const group of groups) materialBuilder._checkImageTransparency(texture, geometry, group);
  for (const callback of callbacks) {
    callback(texture);
    if (texture.transparent) return true;
  }
  return false;
}

async function decode(request: Extract<TextureRequest, { kind: 'decode' }>) {
  const { id, url, tga, toon, alphaGroups } = request;
  const fetchAt = performance.now();
  const response = await fetch(url);
  if (!response.ok) throw new Error('贴图请求失败：' + response.status + ' ' + url);
  let bitmap: ImageBitmap | undefined;
  try {
    const decodeAt = performance.now();
    const decoded = tga ? new TGALoader().parse(await response.arrayBuffer()) as unknown as TexturePixels
      : bitmap = await createImageBitmap(await response.blob(), {
        premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'none',
      });
    const rotateAt = performance.now();
    const image = toon ? rotateToon(decoded) : decoded instanceof ImageBitmap ? readPixels(decoded) : decoded;
    const alphaAt = performance.now();
    const transparent = isTransparent(image, alphaGroups);
    const timings = { fetchMs: decodeAt - fetchAt, decodeMs: rotateAt - decodeAt,
      rotateMs: alphaAt - rotateAt, alphaMs: performance.now() - alphaAt };
    const { data, width, height } = image;
    scope.postMessage({ kind: 'ready', id, image: { data, width, height }, transparent, timings }, [data.buffer]);
  } finally {
    bitmap?.close();
  }
}

scope.onmessage = ({ data }) => {
  if (data.kind === 'geometry') {
    geometry.setAttribute('uv', new BufferAttribute(data.uv, 2));
    geometry.setIndex(new BufferAttribute(data.index, 1));
    geometry.groups = data.groups;
    return;
  }
  void decode(data).catch((error: unknown) => {
    const cause = error instanceof Error ? error : new Error(String(error));
    scope.postMessage({ kind: 'error', id: data.id, message: cause.message, stack: cause.stack });
  });
};
