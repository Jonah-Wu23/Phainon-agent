import { MMDPhysics } from 'three/addons/animation/MMDPhysics.js';
import type { SkinnedMesh } from 'three';

type Native = object;
type NativeConstructor = new (...args: unknown[]) => Native;
type Transform = Native & { getOrigin(): Native; getBasis(): Native };
type Body = Native & { getCenterOfMassTransform(): Transform; getMotionState(): Native };
interface World {
  addRigidBody(body: Body, group: number, mask: number): void;
  removeRigidBody(body: Body): void;
  addConstraint(constraint: Native, disableLinkedCollisions: boolean): void;
  removeConstraint(constraint: Native): void;
}
interface AmmoRuntime {
  destroy(object: Native): void;
  getClass(object: Native): Native;
  getCache(type: Native): Record<number, Native>;
  getPointer(object: Native): number;
}
const scope = globalThis as typeof globalThis & { Ammo: AmmoRuntime };

// Three.js r169 只导出 MMDPhysics；分批调用其初始化方法，沿用原版刚体与约束算法。
interface IncrementalPhysics extends Omit<MMDPhysics, 'world'> {
  world: World;
  _initRigidBodies(bodies: object[]): void;
  _initConstraints(constraints: object[]): void;
}
interface PhysicsData {
  rigidBodies: object[];
  constraints: object[];
}

export function readPhysicsData(mesh: SkinnedMesh): PhysicsData | undefined {
  const data = mesh.geometry.userData.MMD as PhysicsData | undefined;
  return data?.rigidBodies.length ? data : undefined;
}

class AmmoAllocations {
  private readonly runtime = scope.Ammo;
  private readonly allocations: { binding: string; value: Native }[] = [];
  private readonly constructors = new Map<PropertyKey, NativeConstructor>();
  private readonly tracked = new Proxy(this.runtime, {
    get: (runtime, binding, receiver) => {
      const value = Reflect.get(runtime, binding, receiver);
      if (typeof value !== 'function' || typeof value.prototype?.__destroy__ !== 'function') return value;
      let constructor = this.constructors.get(binding);
      if (!constructor) {
        constructor = new Proxy(value as NativeConstructor, {
          construct: (target, args) => {
            const object = Reflect.construct(target, args);
            this.allocations.push({ binding: String(binding), value: object });
            return object;
          },
        });
        this.constructors.set(binding, constructor);
      }
      return constructor;
    },
  });

  // 上游直接从全局 Ammo 创建对象，部分构造参数随后失去引用。同步调用结束即恢复运行时。
  capture<T>(run: () => T): T {
    const previous = scope.Ammo;
    scope.Ammo = this.tracked;
    try {
      return run();
    } finally {
      scope.Ammo = previous;
    }
  }

  dispose() {
    const { runtime } = this;
    const forget = (object: Native) => {
      delete runtime.getCache(runtime.getClass(object))[runtime.getPointer(object)];
    };
    const forgetTransformViews = (transform: Transform) => {
      forget(transform.getOrigin());
      forget(transform.getBasis());
    };
    // 这些访问器返回借用的指针。只清除 JS 包装缓存，C++ 内存由所属对象释放。
    while (this.allocations.length) {
      const { binding, value } = this.allocations.pop()!;
      if (binding === 'btRigidBody') {
        const body = value as Body;
        const transform = body.getCenterOfMassTransform();
        forgetTransformViews(transform);
        forget(transform);
        forget(body.getMotionState());
      } else if (binding === 'btTransform') {
        forgetTransformViews(value as Transform);
      }
      runtime.destroy(value);
    }
  }
}

const BATCH_MS = 4;
const MAX_ITEMS_PER_FRAME = 48;
const WARMUP_STEPS = 24;

export class StagePhysics {
  private readonly ammo = new AmmoAllocations();
  private readonly attachedBodies: Body[] = [];
  private readonly attachedConstraints: Native[] = [];
  private physics?: IncrementalPhysics;
  private bodyIndex = 0;
  private constraintIndex = 0;
  private resetIndex = 0;
  private warmupSteps = 0;

  private readonly mesh: SkinnedMesh;
  private readonly data: PhysicsData;

  constructor(mesh: SkinnedMesh, data: PhysicsData) {
    this.mesh = mesh;
    this.data = data;
  }

  prepareFrame() {
    const end = performance.now() + BATCH_MS;
    return this.ammo.capture(() => {
      if (!this.physics) {
        // 舞台使用加载器返回的原始模型坐标。按上游顺序建完约束后，再把刚体复位到骨骼姿态。
        this.physics = new MMDPhysics(this.mesh, []) as unknown as IncrementalPhysics;
        const { world } = this.physics;
        const addBody = world.addRigidBody.bind(world);
        const addConstraint = world.addConstraint.bind(world);
        world.addRigidBody = (body, group, mask) => {
          addBody(body, group, mask);
          this.attachedBodies.push(body);
        };
        world.addConstraint = (constraint, disableLinkedCollisions) => {
          addConstraint(constraint, disableLinkedCollisions);
          this.attachedConstraints.push(constraint);
        };
      }
      const { physics, data } = this;
      for (let i = 0; i < MAX_ITEMS_PER_FRAME && (i === 0 || performance.now() < end); i++) {
        if (this.bodyIndex < data.rigidBodies.length) {
          physics._initRigidBodies([data.rigidBodies[this.bodyIndex++]!]);
        } else if (this.constraintIndex < data.constraints.length) {
          physics._initConstraints([data.constraints[this.constraintIndex++]!]);
        } else if (this.resetIndex < physics.bodies.length) {
          physics.bodies[this.resetIndex++]!.reset();
        } else {
          physics.warmup(1);
          // 每帧最多预热一次，重模型的求解器能定期把主线程还给输入。
          return ++this.warmupSteps === WARMUP_STEPS;
        }
      }
      return false;
    });
  }

  step(delta: number) {
    this.mesh.updateMatrixWorld(true);
    this.ammo.capture(() => this.physics!.update(delta));
  }

  dispose() {
    if (this.physics) {
      const { world } = this.physics;
      for (const constraint of this.attachedConstraints) world.removeConstraint(constraint);
      for (const body of this.attachedBodies) world.removeRigidBody(body);
      this.attachedConstraints.length = 0;
      this.attachedBodies.length = 0;
      this.physics = undefined;
    }
    this.ammo.dispose();
  }
}
