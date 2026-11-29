import * as THREE from 'three';
import type { StageHitZone } from './embodiment-types';
import { findBone } from './framing';

const zoneNames = ['body', 'head', 'eyes', 'hand', 'shoulder'] as const;
type BoneZone = (typeof zoneNames)[number];

function visibleAt(material: THREE.Material | undefined, uv: THREE.Vector2 | undefined): boolean {
  if (!material?.visible || material.opacity <= .01) return false;
  if (!uv || (!material.transparent && !material.alphaTest)) return true;
  const { map } = material as THREE.MeshToonMaterial;
  if (!(map instanceof THREE.DataTexture) || map.format !== THREE.RGBAFormat || map.type !== THREE.UnsignedByteType) return true;
  const { width, height, data } = map.image;
  if (!data?.length) return true;
  const pixel = map.transformUv(uv.clone());
  const x = Math.min(width - 1, Math.floor(pixel.x * width));
  const y = Math.min(height - 1, Math.floor(pixel.y * height));
  return (Number(data[(y * width + x) * 4 + 3]) / 255) * material.opacity > Math.max(.02, material.alphaTest);
}

export class ModelHit {
  readonly hasHead: boolean;
  private readonly ray = new THREE.Raycaster();
  private readonly zones: number[];
  private readonly head?: THREE.Vector3;
  private readonly eyes: THREE.Vector3[];
  private readonly faceCenter?: THREE.Vector3;
  private readonly eyeSpan: number;
  private readonly positions: THREE.BufferAttribute;
  private readonly rest = new THREE.Vector3();
  private readonly scores = new Float32Array(zoneNames.length);
  private cached?: Float32Array;
  private visited?: Uint8Array;

  constructor(private readonly model: THREE.SkinnedMesh, height: number, aliases?: Record<string, string>) {
    const lookup = (alias: string, ...names: string[]) => findBone(model, [aliases?.[alias], ...names]);
    const head = lookup('head', '頭', 'head', 'Head');
    const leftEye = lookup('left_eye', '左目', 'eye_L', 'LeftEye');
    const rightEye = lookup('right_eye', '右目', 'eye_R', 'RightEye');
    const eyes = lookup('eyes', '両目', 'eyes', 'Eyes');
    this.hasHead = !!head;
    const restPosition = (bone: THREE.Bone) => model.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
    this.head = head && restPosition(head);
    this.eyes = [leftEye, rightEye].flatMap(bone => bone ? [restPosition(bone)] : []);
    this.eyeSpan = this.eyes.length === 2 ? Math.max(this.eyes[0]!.distanceTo(this.eyes[1]!), height * .018) : height * .027;
    this.faceCenter = this.eyes[0]?.clone().lerp(this.eyes[1] ?? this.eyes[0], .5) ?? (eyes && restPosition(eyes));
    this.positions = model.geometry.getAttribute('position') as THREE.BufferAttribute;

    const anchors = new Map<THREE.Object3D, BoneZone>();
    if (head) anchors.set(head, 'head');
    for (const eye of [leftEye, rightEye, eyes]) if (eye) anchors.set(eye, 'eyes');
    for (const [side, mmd, short] of [['left', '左', 'L'], ['right', '右', 'R']] as const) {
      const hand = lookup(side + '_hand', aliases?.[side + '_wrist'] ?? '', mmd + '手首', side + 'Hand', 'wrist_' + short);
      const shoulder = lookup(side + '_shoulder', mmd + '肩', side + 'Shoulder', 'shoulder_' + short);
      const arm = lookup(side + '_arm', mmd + '腕', side + 'Arm', 'arm_' + short);
      if (hand) anchors.set(hand, 'hand');
      if (shoulder) anchors.set(shoulder, 'shoulder');
      if (arm) anchors.set(arm, 'body');
    }
    this.zones = model.skeleton.bones.map(bone => {
      for (let candidate: THREE.Object3D | null = bone; candidate && candidate !== model; candidate = candidate.parent) {
        const zone = anchors.get(candidate);
        if (zone) return zoneNames.indexOf(zone);
      }
      return 0;
    });
  }

  pick(x: number, y: number, camera: THREE.PerspectiveCamera): StageHitZone | undefined {
    if (Math.abs(x) > 1 || Math.abs(y) > 1) return;
    const model = this.model;
    camera.updateMatrixWorld();
    this.ray.setFromCamera(new THREE.Vector2(x, y), camera);
    const getPosition = model.getVertexPosition;
    const visited = this.visited ??= new Uint8Array(this.positions.count);
    const cached = this.cached ??= new Float32Array(this.positions.count * 3);
    visited.fill(0);
    // 射线复用同一顶点的蒙皮结果；Three 仍负责判断三角形内外、正反面与深度。
    model.getVertexPosition = (index, out) => {
      if (visited[index]) return out.fromArray(cached, index * 3);
      getPosition.call(model, index, out).toArray(cached, index * 3);
      visited[index] = 1;
      return out;
    };
    try {
      const materials = Array.isArray(model.material) ? model.material : [model.material];
      for (const hit of this.ray.intersectObject(model, false)) {
        if (hit.face && hit.barycoord && visibleAt(materials[hit.face.materialIndex], hit.uv)) {
          return this.classify([hit.face.a, hit.face.b, hit.face.c], hit.barycoord);
        }
      }
    } finally {
      model.getVertexPosition = getPosition;
    }
  }

  private classify(vertices: number[], bary: THREE.Vector3): StageHitZone {
    const indices = this.model.geometry.getAttribute('skinIndex') as THREE.BufferAttribute;
    const weights = this.model.geometry.getAttribute('skinWeight') as THREE.BufferAttribute;
    this.scores.fill(0);
    this.rest.set(0, 0, 0);
    for (const [corner, vertex] of vertices.entries()) {
      const ratio = bary.getComponent(corner);
      this.rest.x += this.positions.getX(vertex) * ratio;
      this.rest.y += this.positions.getY(vertex) * ratio;
      this.rest.z += this.positions.getZ(vertex) * ratio;
      for (let i = 0; i < 4; i++) {
        const zone = this.zones[indices.getComponent(vertex, i)] ?? 0;
        this.scores[zone] = this.scores[zone]! + weights.getComponent(vertex, i) * ratio;
      }
    }
    const zone = zoneNames[this.scores.indexOf(Math.max(...this.scores))];
    if (zone === 'eyes' || zone === 'hand' || zone === 'shoulder') return zone;
    const p = this.rest;
    const eye = this.faceCenter;
    const span = this.eyeSpan;
    if (eye && (zone === 'head' || (this.head && p.y >= this.head.y && p.z >= this.head.z))) {
      if (p.z >= eye.z - span * .28 && Math.abs(p.x - eye.x) <= span * 1.45
        && p.y >= eye.y - span * 1.15 && p.y <= eye.y + span * .54) {
        if (this.eyes.some(e => Math.hypot((p.x - e.x) / .49, (p.y - e.y) / .31) <= span)) return 'eyes';
        return 'face';
      }
    }
    if (zone === 'head' || (this.head && p.y > this.head.y + span * .4 && Math.abs(p.x - this.head.x) < span * 3)) return 'head';
    return 'body';
  }
}
