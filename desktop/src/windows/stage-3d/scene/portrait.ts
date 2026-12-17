import * as THREE from 'three';
import { findBone } from './framing';
import { portraitShader } from './portrait-light';

export type Surface = 'face' | 'hair' | 'skin' | 'cloth' | 'metal' | 'brow' | 'sclera' | 'glint' | 'iris' | 'detail';
export interface PortraitRig {
  faceMap: string;
  backdrop?: string;
  eyesY: number;
  headRadius: number;
  materials: Record<string, Surface>;
}

export async function loadPortrait(url: string, rig: PortraitRig, mesh: THREE.SkinnedMesh,
  headName: string | undefined, signal: AbortSignal) {
  const head = findBone(mesh, [headName, '頭', 'head']);
  if (!head || !Number.isFinite(rig.eyesY) || !(rig.headRadius > 0)) throw new Error('近景材质缺少头骨或眼部定位');
  if (!/^[a-zA-Z0-9_-]+\.png$/.test(rig.faceMap)) throw new Error('面部贴图须位于模型目录');
  const address = new URL(rig.faceMap, new URL(url, self.location.href));
  const response = await fetch(address, { signal });
  if (!response.ok) throw new Error('面部阴影贴图读取失败 ' + response.status);
  const image = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const map = new THREE.Texture(image);
  map.flipY = false;
  map.colorSpace = THREE.NoColorSpace;
  map.needsUpdate = true;
  return { rig, head, map, image, direction: new THREE.Vector3(), right: new THREE.Vector3() };
}
export type Portrait = Awaited<ReturnType<typeof loadPortrait>>;

export function paintPortrait(mesh: THREE.SkinnedMesh, materials: THREE.MeshToonMaterial[],
  portrait: Portrait, themeId: string | undefined, eco: boolean) {
  const { rig, head, direction, right } = portrait;
  const lamp = themeId === 'floating_chessboard_night';
  const groups = mesh.geometry.groups.slice();
  const before = mesh.onBeforeRender;
  const rotation = new THREE.Matrix4();
  mesh.onBeforeRender = function(renderer, scene, camera, geometry, material, group) {
    before.call(this, renderer, scene, camera, geometry, material, group);
    rotation.multiplyMatrices(camera.matrixWorldInverse, head.matrixWorld);
    direction.set(0,0,1).transformDirection(rotation);
    right.set(1,0,0).transformDirection(rotation);
  };
  const surfaces = materials.map(m => rig.materials[m.name] ?? 'cloth');
  materials.forEach((m, i) => {
    const surface = surfaces[i]!;
    if (m.map) m.color.setScalar(1);
    m.toneMapped = false;
    const ink = surface === 'hair' ? [.115,.103,.177] : surface === 'face' ? [.38,.156,.12] : [.044,.026,.033];
    m.userData.outlineParameters = { thickness: surface === 'hair' ? .0031 : .00265,
      color: ink, alpha: .94, visible: ['hair','skin','metal','cloth','face'].includes(surface) };
    // 只把实际通过深度检测的刘海留下。其余几何覆盖发丝时会抹去标记。
    if (!eco) {
      m.stencilWrite = true;
      m.stencilRef = surface === 'hair' ? 1 : 0;
      m.stencilZPass = THREE.ReplaceStencilOp;
    }
    if (surface === 'hair') {
      m.transparent = false;
      m.alphaTest = .42;
      m.depthWrite = true;
    }
    portraitShader(m, surface, portrait, lamp);
  });
  if (!eco) {
    // 复用同一批蒙皮与表情顶点。只在发丝像素内重建面部深度，再画可见的眉睫与虹膜。
    // 描边使用主深度缓冲。画完眼部后写回发丝深度，挡住刘海内侧的反向外壳。
    for (const kind of ['face','sclera','iris','glint','brow','hair'] as const) {
      for (const group of groups) {
        const i = group.materialIndex ?? 0;
        if (surfaces[i] !== kind) continue;
        const overlay = materials[i]!.clone();
        overlay.userData.outlineParameters = { visible: false };
        overlay.transparent = true;
        overlay.forceSinglePass = true;
        overlay.side = kind === 'hair' ? THREE.DoubleSide : THREE.FrontSide;
        overlay.stencilFunc = THREE.EqualStencilFunc;
        overlay.stencilRef = 1;
        overlay.stencilWriteMask = 0;
        overlay.depthFunc = kind === 'face' ? THREE.AlwaysDepth : THREE.LessEqualDepth;
        overlay.depthWrite = kind === 'face' || kind === 'hair';
        overlay.colorWrite = !overlay.depthWrite;
        overlay.polygonOffset = overlay.colorWrite;
        overlay.polygonOffsetUnits = -2;
        portraitShader(overlay, kind, portrait, lamp, true);
        mesh.geometry.addGroup(group.start, group.count, materials.push(overlay) - 1);
      }
    }
  }
  return () => {
    mesh.onBeforeRender = before;
    mesh.geometry.groups.length = groups.length;
    portrait.map.dispose();
    portrait.image.close();
  };
}
