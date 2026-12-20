import * as THREE from 'three';
import { findBone } from './framing';
import { portraitShader } from './portrait-light';

export type Surface = 'face' | 'hair' | 'skin' | 'cloth' | 'metal' | 'brow' | 'sclera' | 'glint' | 'iris' | 'detail' | 'hidden';
export interface PortraitRig {
  stellar?: Record<'hair' | 'body', [string, string, string]>;
  bust?: { scale: number; headroom: number; center: number };
  yaw?: number;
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
  async function load(file: string, ramp = false) {
    if (!/^[a-zA-Z0-9_-]+\.png$/.test(file)) throw new Error('材质贴图须位于模型目录');
    const response = await fetch(new URL(file, new URL(url, self.location.href)), { signal });
    if (!response.ok) throw new Error(file + ' 读取失败 ' + response.status);
    const image = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const texture = new THREE.Texture(image);
    texture.flipY = false;
    texture.colorSpace = ramp ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (ramp) {
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
    }
    texture.needsUpdate = true;
    return texture;
  }
  const layers = ([mask, warm, cool]: [string,string,string]) =>
    Promise.all([load(mask), load(warm, true), load(cool, true)] as const);
  const [map, hair, body] = await Promise.all([load(rig.faceMap),
    rig.stellar && layers(rig.stellar.hair), rig.stellar && layers(rig.stellar.body)]);
  return { rig, head, map, hair, body, direction: new THREE.Vector3(), right: new THREE.Vector3() };
}
export type Portrait = Awaited<ReturnType<typeof loadPortrait>>;

// 按蒙皮后的几何法线扩张背面，让发束交叠处和外轮廓共用同一层墨线。
function hairShell(source: THREE.MeshToonMaterial) {
  const shell = source.clone();
  shell.side = THREE.BackSide;
  shell.userData.outlineParameters = { visible: false };
  shell.customProgramCacheKey = () => 'portrait-hair-shell';
  shell.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
      vec4 mvPosition = modelViewMatrix * vec4(transformed,1.);
      vec3 outward = -normalize(transformedNormal);
      mvPosition.xy += outward.xy * mix(.023,.017,smoothstep(.35,.9,abs(outward.z)));
      mvPosition.z += outward.z * .007 + .006;
      gl_Position = projectionMatrix * mvPosition;
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      outgoingLight = vec3(.119,.102,.114);
      #include <opaque_fragment>
    `);
  };
  return shell;
}

export function paintPortrait(mesh: THREE.SkinnedMesh, materials: THREE.MeshToonMaterial[],
  portrait: Portrait, themeId: string | undefined, eco: boolean) {
  const { rig, head, direction, right } = portrait;
  const lamp = themeId === 'floating_chessboard_night' || themeId === 'secret_base_night';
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
    if (surface === 'hidden') {
      m.visible = false;
      m.userData.outlineParameters = { visible: false };
      return;
    }
    if (m.map) m.color.setScalar(1);
    m.toneMapped = false;
    const ink = surface === 'hair' ? [.115,.103,.177] : surface === 'face' ? [.38,.156,.12] : [.044,.026,.033];
    m.userData.outlineParameters = { thickness: surface === 'hair' ? .0031 : .00265,
      color: ink, alpha: .94, visible: ['hair','skin','metal','cloth','face'].includes(surface) };
    if (rig.stellar) {
      m.userData.outlineParameters.thickness = .0041;
      m.userData.outlineParameters.color = surface === 'face' ? [.32,.14,.14] : [.037,.017,.033];
      if (surface === 'hair') m.userData.outlineParameters.visible = false;
    }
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
    if (rig.stellar) {
      for (const group of groups) {
        const i = group.materialIndex ?? 0;
        if (surfaces[i] !== 'hair') continue;
        const shell = hairShell(materials[i]!);
        mesh.geometry.addGroup(group.start, group.count, materials.push(shell) - 1);
      }
    }
    // 复用同一批蒙皮与表情顶点。只在发丝像素内重建面部深度，再画可见的眉睫与虹膜。
    // 描边使用主深度缓冲。画完眼部后写回发丝深度，挡住刘海内侧的反向外壳。
    for (const kind of ['face','sclera','iris','glint','brow','hair'] as const) {
      if (rig.stellar && (kind === 'face' || kind === 'hair')) continue;
      for (const group of groups) {
        const i = group.materialIndex ?? 0;
        if (surfaces[i] !== kind) continue;
        const overlay = materials[i]!.clone();
        overlay.userData.outlineParameters = { visible: false };
        overlay.transparent = true;
        if (rig.stellar) {
          overlay.blending = THREE.NormalBlending;
          overlay.premultipliedAlpha = false;
        }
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
    for (const texture of [portrait.map, ...portrait.hair ?? [], ...portrait.body ?? []]) {
      texture.dispose();
      texture.image.close();
    }
  };
}
