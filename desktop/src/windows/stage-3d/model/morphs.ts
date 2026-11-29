import { BufferAttribute, DynamicDrawUsage, type SkinnedMesh } from 'three';
import type { MorphPacket } from './protocol';

export class ModelMorphs {
  private readonly position: BufferAttribute;
  private readonly animated: number[];
  private readonly previous: Float32Array;
  private readonly activeGroups = new Set<number>();
  private readonly touched = new Set<number>();
  private base?: Float32Array;
  private first = Infinity;
  private last = -1;

  constructor(mesh: SkinnedMesh, names: readonly { name: string }[], private readonly morphs: readonly (MorphPacket | null)[]) {
    this.position = (mesh.geometry.getAttribute('position') as BufferAttribute).setUsage(DynamicDrawUsage);
    this.animated = mesh.morphTargetInfluences = new Array<number>(names.length).fill(0);
    mesh.morphTargetDictionary = Object.create(null) as Record<string, number>;
    for (const [index, { name }] of names.entries()) {
      if (morphs[index]) mesh.morphTargetDictionary[name] = index;
    }
    this.previous = new Float32Array(names.length);
  }

  update(additive: ReadonlyMap<number, number>) {
    let changed = false;
    for (let i = 0; i < this.animated.length; i++) {
      const weight = Math.fround(Math.min(1, (this.animated[i] ?? 0) + (additive.get(i) ?? 0)));
      if (this.previous[i] === weight) continue;
      this.previous[i] = weight;
      changed = true;
    }
    if (!changed) return;
    const position = this.position.array as Float32Array;
    this.base ??= position.slice();
    this.first = Infinity;
    this.last = -1;
    for (const offset of this.touched) {
      position[offset] = this.base[offset]!;
      position[offset + 1] = this.base[offset + 1]!;
      position[offset + 2] = this.base[offset + 2]!;
      this.include(offset);
    }
    this.touched.clear();
    for (let i = 0; i < this.previous.length; i++) this.apply(i, this.previous[i]!, position);
    if (this.last < 0) return;
    this.position.addUpdateRange(this.first, this.last + 3 - this.first);
    this.position.needsUpdate = true;
  }

  private include(offset: number) {
    this.first = Math.min(this.first, offset);
    this.last = Math.max(this.last, offset);
  }

  private apply(index: number, weight: number, position: Float32Array) {
    const morph = this.morphs[index];
    if (!morph || !weight) return;
    if (morph.kind === 'group') {
      if (this.activeGroups.has(index)) return;
      this.activeGroups.add(index);
      for (let i = 0; i < morph.indices.length; i++) this.apply(morph.indices[i]!, weight * morph.values[i]!, position);
      this.activeGroups.delete(index);
      return;
    }
    for (let i = 0; i < morph.indices.length; i++) {
      const offset = morph.indices[i]! * 3;
      for (let axis = 0; axis < 3; axis++) position[offset + axis] = position[offset + axis]! + weight * morph.values[i * 3 + axis]!;
      this.touched.add(offset);
      this.include(offset);
    }
  }
}
