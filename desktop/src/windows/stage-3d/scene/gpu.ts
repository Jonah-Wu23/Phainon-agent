import * as THREE from 'three';
import type { OutlineEffect } from 'three/addons/effects/OutlineEffect.js';
import type { Landscape } from './landscape';

export type GpuJob = [phase: string, run: () => void];

function withMaterial(mesh: THREE.SkinnedMesh, material: THREE.Material | THREE.Material[], run: () => void) {
  const original = mesh.material;
  mesh.material = material;
  try { run(); } finally { mesh.material = original; }
}

function collectOutlineMaterials(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera,
  mesh: THREE.SkinnedMesh, outline: OutlineEffect) {
  const render = renderer.render;
  let collected: THREE.Material[] = [];
  // OutlineEffect 在 render 回调前装入正式轮廓材质，随后恢复模型材质。这里仅取出材质。
  renderer.render = () => { collected = Array.isArray(mesh.material) ? [...mesh.material] : [mesh.material]; };
  try { outline.renderOutline(scene, camera); } finally { renderer.render = render; }
  return collected;
}

export function* prepareGraphics(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera,
  mesh: THREE.SkinnedMesh, outline: OutlineEffect, landscape?: Landscape): Generator<GpuJob> {
  const surfaces = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  let edges: THREE.Material[] = [];
  yield ['outline-materials', () => { edges = collectOutlineMaterials(renderer, scene, camera, mesh, outline); }];
  for (const material of new Set(surfaces)) {
    if (material.visible) yield ['compile-surface', () => withMaterial(mesh, material, () => renderer.compile(mesh, camera, scene))];
  }
  for (const material of new Set(edges)) {
    if (material.visible) yield ['compile-outline', () => withMaterial(mesh, material, () => renderer.compile(mesh, camera, scene))];
  }
  if (landscape) yield* landscape.prepare(renderer);

  const textures = new Set<THREE.Texture>();
  for (const material of surfaces) {
    for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
  }
  for (const texture of textures) {
    const { width, height } = texture.image;
    if (!(texture instanceof THREE.DataTexture) || width * height <= 512 * 512) {
      yield ['upload-texture', () => renderer.initTexture(texture)];
      continue;
    }
    // 先分配原尺寸存储，再按行上传；最后一片到达后一次生成 mipmap。
    yield ['allocate-texture', () => {
      texture.source.dataReady = false;
      try { renderer.initTexture(texture); } finally { texture.source.dataReady = true; }
    }];
    const rows = Math.max(1, Math.floor(1024 * 1024 / (width * 4)));
    for (let y = 0; y < height; y += rows) {
      const end = Math.min(height, y + rows);
      yield ['upload-texture-rows', () => {
        const region = new THREE.Box2(new THREE.Vector2(0, y), new THREE.Vector2(width, end));
        const mipmaps = texture.generateMipmaps;
        texture.generateMipmaps = mipmaps && end === height;
        try { renderer.copyTextureToTexture(texture, texture, region, new THREE.Vector2(0, y)); }
        finally { texture.generateMipmaps = mipmaps; }
      }];
    }
  }

  // 首次发出真实绘制命令时，Three.js 才会上传顶点、索引和骨骼。加载遮罩下只预绘一个材质组。
  const index = surfaces.findIndex(material => material.visible);
  if (index >= 0) yield ['upload-mesh', () => {
    const isolated: THREE.Material[] = [];
    isolated[index] = surfaces[index]!;
    renderer.setScissor(0, 0, 1, 1);
    renderer.setScissorTest(true);
    try { withMaterial(mesh, Array.isArray(mesh.material) ? isolated : surfaces[index]!, () => renderer.render(scene, camera)); }
    finally { renderer.setScissorTest(false); }
  }];
}
