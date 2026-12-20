import * as THREE from 'three';
import type { StageEmbodiment } from './embodiment-types';

export type Framing = 'bust' | 'half' | 'full';

const boneNames = {
  head: ['頭', 'head', 'Head'],
  leftEye: ['左目', 'eye_L', 'LeftEye'],
  rightEye: ['右目', 'eye_R', 'RightEye'],
  chest: ['上半身2', 'chest', 'Chest'],
  upperBody: ['上半身', 'spine', 'Spine'],
  neck: ['首', 'neck', 'Neck'],
  eyes: ['両目', 'eyes', 'Eyes'],
  waist: ['下半身', 'hips', 'Hips', '腰'],
} as const;

export function findBone(mesh: THREE.SkinnedMesh, names: readonly (string | undefined)[]) {
  for (const name of names) {
    if (!name) continue;
    const bone = mesh.skeleton.bones.find(candidate => candidate.name === name);
    if (bone) return bone;
  }
}

const FIELD_OF_VIEW = 30;
const SPAN_PER_DISTANCE = 2 * Math.tan(THREE.MathUtils.degToRad(FIELD_OF_VIEW / 2));

function findCrown(mesh: THREE.SkinnedMesh, eye: THREE.Vector3, height: number) {
  const vertex = new THREE.Vector3();
  const crown = eye.clone().add(new THREE.Vector3(0, height * .045, 0));
  const positions = mesh.geometry.getAttribute('position');
  // 部分 PMX 把备用配件放在角色侧面；胸像只用头部附近的最高点。
  for (let i = 0; i < positions.count; i++) {
    vertex.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld);
    if (vertex.y > crown.y && vertex.y < eye.y + height * .12 &&
        Math.abs(vertex.z - eye.z) < height * .10 && Math.abs(vertex.x - eye.x) < height * .12) crown.copy(vertex);
  }
  return crown;
}

export class CameraFraming {
  readonly camera: THREE.PerspectiveCamera;
  readonly box: THREE.Box3;
  readonly height: number;
  readonly head?: THREE.Bone;
  readonly neck?: THREE.Bone;
  readonly chest?: THREE.Bone;
  readonly gazeBones: THREE.Bone[];
  readonly wrists: THREE.Bone[];
  readonly pelvis?: THREE.Bone;
  readonly foot: THREE.Vector3;
  private crown: THREE.Vector3;
  private eye: THREE.Vector3;
  private soleDepth: number;
  private breast: number;
  private waist: number;
  private shot: Framing = 'bust';
  private current = new THREE.Vector4();
  private start = new THREE.Vector4();
  private goal = new THREE.Vector4();
  private changedAt = 0;

  constructor(mesh: THREE.SkinnedMesh, aliases?: Record<string, string>,
    private readonly bust?: import('./portrait').PortraitRig['bust']) {
    mesh.updateMatrixWorld(true);
    mesh.computeBoundingBox();
    this.box = mesh.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
    const size = this.box.getSize(new THREE.Vector3());
    if (!Number.isFinite(size.y) || size.y <= 0) throw new Error('模型包围盒没有有效身高');
    this.height = size.y;
    this.head = findBone(mesh, [aliases?.head, ...boneNames.head]);
    this.neck = findBone(mesh, [aliases?.neck, ...boneNames.neck]);
    this.chest = findBone(mesh, [...boneNames.chest, aliases?.upper_body, ...boneNames.upperBody]);
    const leftEyeBone = findBone(mesh, [aliases?.left_eye, ...boneNames.leftEye]);
    const rightEyeBone = findBone(mesh, [aliases?.right_eye, ...boneNames.rightEye]);
    const eyes = findBone(mesh, [aliases?.eyes, ...boneNames.eyes]);
    const leftEye = leftEyeBone?.getWorldPosition(new THREE.Vector3());
    const rightEye = rightEyeBone?.getWorldPosition(new THREE.Vector3());
    this.gazeBones = [...new Set([leftEyeBone, rightEyeBone].filter((bone): bone is THREE.Bone => !!bone))];
    if (!this.gazeBones.length && eyes) this.gazeBones.push(eyes);
    const headPosition = this.head?.getWorldPosition(new THREE.Vector3());
    const boxCenter = this.box.getCenter(new THREE.Vector3());
    this.eye = leftEye ?? rightEye ?? eyes?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3(headPosition?.x ?? boxCenter.x,
      headPosition ? headPosition.y + size.y * .035 : this.box.max.y - size.y * .085,
      headPosition?.z ?? boxCenter.z);
    if (leftEye && rightEye) this.eye.lerp(rightEye, .5);
    const ankles = [findBone(mesh, ['左足首', 'LeftFoot', 'foot.L']), findBone(mesh, ['右足首', 'RightFoot', 'foot.R'])]
      .flatMap(bone => bone ? [bone.getWorldPosition(new THREE.Vector3())] : []);
    const ankle = ankles[0]?.clone().lerp(ankles[1] ?? ankles[0], .5);
    // 用脚踝确定地面，避免长披风、光环和备用配件改变取景或接触影。
    this.foot = ankle ?? new THREE.Vector3(boxCenter.x, this.box.min.y, boxCenter.z);
    this.soleDepth = this.foot.z;
    if (ankle) {
      const bodyHeight = (this.eye.y - ankle.y) / .87;
      if (bodyHeight > 0) this.height = Math.min(size.y, bodyHeight);
      const pivot = ankle.clone();
      const vertex = new THREE.Vector3();
      const positions = mesh.geometry.getAttribute('position');
      this.foot.y = Math.max(this.box.min.y, pivot.y - this.height * .04);
      for (let i = 0; i < positions.count; i++) {
        vertex.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld);
        const nearShoe = ankles.some(point => Math.abs(vertex.x - point.x) < this.height * .06 &&
          Math.abs(vertex.z - point.z) < this.height * .11);
        if (!nearShoe || vertex.y > pivot.y || vertex.y < pivot.y - this.height * .10) continue;
        this.foot.y = Math.min(this.foot.y, vertex.y);
        this.soleDepth = Math.max(this.soleDepth, vertex.z + Math.abs(vertex.x - pivot.x) * .30);
      }
    }
    this.pelvis = findBone(mesh, boneNames.waist);
    this.wrists = [findBone(mesh, ['左手首', 'LeftHand', 'hand.L']), findBone(mesh, ['右手首', 'RightHand', 'hand.R'])]
      .filter((bone): bone is THREE.Bone => !!bone);
    this.crown = findCrown(mesh, this.eye, this.height);
    this.breast = (this.chest?.getWorldPosition(new THREE.Vector3()).y ?? this.eye.y - size.y * .16) + size.y * .02;
    const waist = this.pelvis?.getWorldPosition(new THREE.Vector3());
    this.waist = waist?.y ?? this.box.min.y + size.y * .47;
    this.camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, size.y * .001, size.y * 20);
    this.resize(1, 1, 0, true);
  }

  resize(width: number, height: number, now: number, immediate = false) {
    this.camera.aspect = width / height;
    this.retarget(now, immediate);
  }

  setShot(shot: Framing, now: number, immediate = false) {
    if (this.shot === shot) return;
    this.shot = shot;
    this.retarget(now, immediate);
  }

  private retarget(now: number, immediate: boolean) {
    const aspect = this.camera.aspect;
    let span: number;
    let y: number;
    let z = this.box.max.z;
    if (this.shot === 'bust') {
      // 先完整保留发饰，再按胸口确定下缘；眼睛在画面中的高度随头部比例变化。
      span = THREE.MathUtils.clamp((this.crown.y - this.breast) / .88, this.height * .26, this.height * .32);
      span = Math.max(span * (this.bust?.scale ?? 1), this.height * .19 / aspect);
      z = this.eye.z;
      y = this.crown.y - (.5 - (this.bust?.headroom ?? .12)) * (span + SPAN_PER_DISTANCE * (z - this.crown.z));
    } else if (this.shot === 'half') {
      const upperBody = THREE.MathUtils.clamp(this.crown.y - this.waist, this.height * .43, this.height * .59);
      span = Math.max(upperBody / .86, this.height * .31 / aspect);
      z = this.eye.z;
      y = this.crown.y - .39 * (span + SPAN_PER_DISTANCE * (z - this.crown.z));
    } else {
      z = this.foot.z;
      const crownDepth = SPAN_PER_DISTANCE * (this.crown.z - z);
      const shoeDepth = SPAN_PER_DISTANCE * (this.soleDepth - z);
      span = Math.max((this.crown.y - this.foot.y + .42 * crownDepth + .46 * shoeDepth) / .88,
        this.height * .42 / aspect);
      y = this.foot.y + (span - shoeDepth) * .46;
    }
    const x = this.eye.x;
    this.start.copy(this.current);
    const offset = this.shot === 'bust' && this.bust ? this.bust.center - .5 : .035;
    this.goal.set(x - span * aspect * offset, y, span, z);
    this.changedAt = now;
    if (immediate) this.start.copy(this.goal);
    this.update(now);
  }

  update(now: number) {
    const t = THREE.MathUtils.clamp((now - this.changedAt) / 600, 0, 1);
    const eased = t * t * (3 - 2 * t);
    this.current.lerpVectors(this.start, this.goal, eased);
    const { x, y, z: span, w: depth } = this.current;
    this.camera.position.set(x, y, depth + span / SPAN_PER_DISTANCE);
    this.camera.updateProjectionMatrix();
  }
}

function aimBone(bone: THREE.Bone, tip: THREE.Bone, direction: THREE.Vector3) {
  const inverse = bone.getWorldQuaternion(new THREE.Quaternion()).invert();
  const rest = tip.getWorldPosition(new THREE.Vector3()).sub(bone.getWorldPosition(new THREE.Vector3()));
  rest.normalize().applyQuaternion(inverse);
  direction.normalize().applyQuaternion(inverse);
  bone.quaternion.multiply(new THREE.Quaternion().setFromUnitVectors(rest, direction));
}

export function relaxArms(mesh: THREE.SkinnedMesh, armSpread = 0) {
  for (const [prefix, side] of [['左', 1], ['右', -1]] as const) {
    const arm = findBone(mesh, [prefix + '腕', prefix + '肩']);
    const elbow = findBone(mesh, [prefix + 'ひじ', prefix + '肘']);
    const wrist = findBone(mesh, [prefix + '手首']);
    if (!arm || !elbow || !wrist) continue;
    // 用手肘和手腕的位置求旋转，经过腕捩、手捩时也不依赖骨骼的局部轴向。
    aimBone(arm, elbow, new THREE.Vector3(side * (.16 + armSpread), -1, -.04));
    aimBone(elbow, wrist, new THREE.Vector3(side * (armSpread - .05), -1, .16));
  }
  mesh.updateMatrixWorld(true);
}

const desk = new THREE.Vector2(-.8, -.8);
const assistant = new THREE.Vector2(.78, -.62);
const away = new THREE.Vector2(.92, .76);

export class IdleMotion {
  private readonly head?: THREE.Bone;
  private readonly offsets = new Map<THREE.Bone, THREE.Quaternion>();
  private readonly gaze = new THREE.Vector2();
  private readonly euler = new THREE.Euler();
  private touchAt = -Infinity;
  private touchSide = 1;

  constructor(private readonly framing: CameraFraming) {
    this.head = framing.head ?? framing.neck;
    for (const bone of new Set([this.head, framing.chest, framing.pelvis, ...framing.gazeBones, ...framing.wrists])) {
      if (bone) this.offsets.set(bone, new THREE.Quaternion());
    }
  }

  touch(now: number, x: number) {
    this.touchAt = now;
    this.touchSide = x < 0 ? -1 : 1;
  }

  clearOffsets() {
    for (const [bone, q] of this.offsets) bone.quaternion.multiply(q.invert());
  }

  update(now: number, seconds: number, delta: number, pointer: THREE.Vector2, reduced: boolean,
    target: StageEmbodiment['gaze_target'], nodding: boolean, resting: boolean, counterYaw: number) {
    switch (target) {
      case 'desk': this.gaze.lerp(desk, 1 - Math.exp(-delta * 5)); break;
      case 'assistant': this.gaze.lerp(assistant, 1 - Math.exp(-delta * 5)); break;
      case 'away': this.gaze.lerp(away, 1 - Math.exp(-delta * 5)); break;
      case 'user': this.gaze.lerp(pointer, 1 - Math.exp(-delta * 5)); break;
    }
    const touch = Math.max(0, 1 - (now - this.touchAt) / 280) ** 2;
    const pitch = -this.gaze.y * .14;
    const yaw = this.gaze.x * Math.PI / 12;
    const gazeShare = this.framing.gazeBones.length ? .75 : 1;
    const nod = nodding && !reduced ? (1 - Math.cos(seconds * 6)) * .019 : 0;
    if (this.head) this.rotate(this.head, pitch * gazeShare + nod - touch * .035,
      counterYaw + yaw * gazeShare + touch * this.touchSide * (reduced ? .032 : .080));
    for (const eye of this.framing.gazeBones) this.rotate(eye, pitch * .25, yaw * .25);
    if (this.framing.chest) this.rotate(this.framing.chest, reduced ? 0 : Math.sin(seconds * 1.65) * .008, 0);
    if (reduced || !resting) return;
    const balance = Math.sin(seconds * .69);
    if (this.framing.pelvis) this.rotate(this.framing.pelvis, 0, 0, balance * .019);
    this.framing.wrists.forEach((wrist, i) => {
      const hand = Math.sin(seconds * 1.21 + i * 1.63);
      this.rotate(wrist, hand * .032, hand * .021, balance * (i === 0 ? .014 : -.014));
    });
  }

  private rotate(bone: THREE.Bone, pitch: number, yaw: number, roll = 0) {
    this.euler.set(pitch, yaw, roll, 'YXZ');
    bone.quaternion.multiply(this.offsets.get(bone)!.setFromEuler(this.euler));
  }
}
