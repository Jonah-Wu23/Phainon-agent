import type * as THREE from 'three';

export interface PmxData {
  metadata: { format: string; materialCount: number; morphCount: number };
  materials: object[];
  textures: string[];
  morphs: { name: string; type: number; elements: object[] }[];
}

export interface MmdGeometry extends THREE.BufferGeometry {
  bones: object[];
}

export type MmdTexture = THREE.Texture & {
  transparent?: boolean;
  readyCallbacks?: ((texture: THREE.Texture) => void)[];
};

export interface MaterialBuilder {
  _loadTexture(path: string, textures: Record<string, MmdTexture>,
    params?: { isToonTexture?: boolean; isDefaultToonTexture?: boolean }, ...callbacks: unknown[]): MmdTexture;
  _checkImageTransparency(texture: MmdTexture, geometry: THREE.BufferGeometry, group: number): void;
  _getRotatedImage(image: ImageData): ImageData;
}

export interface MeshBuilder {
  geometryBuilder: { build(data: PmxData): MmdGeometry };
  materialBuilder: MaterialBuilder;
  build(data: PmxData, resourcePath: string): THREE.SkinnedMesh;
}

export interface AttributePacket {
  array: THREE.TypedArray;
  itemSize: number;
  normalized: boolean;
  name: string;
}

export interface MorphPacket {
  kind: 'vertex' | 'group';
  indices: Uint32Array;
  values: Float32Array;
}

export interface ModelPacket {
  source: { url: string; bytes: number; vertices: number; bones: number };
  data: PmxData;
  attributes: Record<string, AttributePacket>;
  index: AttributePacket;
  morphs: (MorphPacket | null)[];
  groups: THREE.BufferGeometry['groups'];
  bones: object[];
  userData: Record<string, unknown>;
  sphere: { center: number[]; radius: number };
  timings: { fetchMs: number; parseMs: number; geometryMs: number };
}

export type WorkerReply =
  | { kind: 'progress'; fraction: number }
  | { kind: 'ready'; model: ModelPacket; sentAt: number }
  | { kind: 'error'; message: string; stack?: string };

export interface TexturePixels {
  data: Uint8Array<ArrayBuffer> | Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
}

export type TextureRequest =
  | { kind: 'geometry'; uv: THREE.TypedArray; index: THREE.TypedArray; groups: THREE.BufferGeometry['groups'] }
  | { kind: 'decode'; id: number; url: string; tga: boolean; toon: boolean; alphaGroups: number[] };

export type TextureReady = {
  kind: 'ready'; id: number; image: TexturePixels; transparent: boolean;
  timings: { fetchMs: number; decodeMs: number; rotateMs: number; alphaMs: number };
};

export type TextureReply = TextureReady | { kind: 'error'; id: number; message: string; stack?: string };
