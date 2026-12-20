/// <reference lib="webworker" />
import * as THREE from 'three';
import { OutlineEffect } from 'three/addons/effects/OutlineEffect.js';
import { ensureAmmoLoaded } from '../model/ammo';
import { loadModelWithId } from '../model/load';
import { createAppearance, StageLighting } from './appearance';
import { loadPortrait } from './portrait';
import { CameraFraming, relaxArms } from './framing';
import type { StageHitZone, StageTouch } from './embodiment-types';
import { ModelHit } from './model-hit';
import { MotionManifest } from './motion-manifest';
import { StagePerformance } from './stage-performance';
import { StageTouches } from './touch';
import { prepareGraphics, type GpuJob } from './gpu';
import { Landscape } from './landscape';
import { readPhysicsData, StagePhysics } from './physics';
import type { SceneCommand, SceneInit, SceneReply, SceneTiming } from './worker-protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;

function reply(message: SceneReply, transfer: Transferable[] = []) {
  scope.postMessage(message, transfer);
}

function relayTimings(records: PerformanceEntry[]) {
  const entries: SceneTiming[] = [];
  for (const record of records) {
    if (!record.name.startsWith('easel:stage:') && !record.name.startsWith('easel:pmx:')) continue;
    const { name, entryType, startTime, duration, detail } = record as PerformanceMark | PerformanceMeasure;
    entries.push({ name, entryType, startTime, duration, detail });
    if (entryType === 'mark') performance.clearMarks(name);
    else performance.clearMeasures(name);
  }
  if (entries.length) reply({ kind: 'timing', timeOrigin: performance.timeOrigin, entries });
}

function errorDetails(cause: unknown) {
  const error = cause instanceof Error ? cause : new Error(String(cause));
  return { message: error.message, stack: error.stack };
}

function start({ canvas, url, loadId, rig, motionManifestUrl, size, state, transparent, eco }: SceneInit) {
  const observer = new PerformanceObserver(list => relayTimings(list.getEntries()));
  observer.observe({ entryTypes: ['mark', 'measure'] });
  const abort = new AbortController();
  const scene = new THREE.Scene();
  const display = new THREE.Group();
  const yaw = transparent ? 0 : THREE.MathUtils.degToRad(rig?.portrait?.yaw ?? -17);
  const vertical = new THREE.Vector3(0, 1, 0);
  const pivotOffset = new THREE.Vector3();
  scene.add(display);
  const pointer = new THREE.Vector2();
  let renderer: THREE.WebGLRenderer | undefined;
  let landscape: Landscape | undefined;
  let lighting: StageLighting | undefined;
  let restoreAppearance: (() => void) | undefined;
  let disposeModel: (() => void) | undefined;
  let camera: CameraFraming | undefined;
  let performanceRig: StagePerformance | undefined;
  let modelHit: ModelHit | undefined;
  const touchFeedback: { hit_zone: StageHitZone; inputAt: number }[] = [];
  const touchReports: StageTouch[] = [];
  let touchX = 0;
  const touches = new StageTouches((zone, inputAt) => {
    performanceRig?.touch(performance.now(), touchX);
    touchFeedback.push({ hit_zone: zone, inputAt });
  }, (zone, gesture) => performanceRig?.playTouch(state.timeline, zone, gesture),
  touch => {
    if (touchFeedback.length) touchReports.push(touch);
    else reply({ kind: 'touch', touch });
  });
  let physics: StagePhysics | undefined;
  let outline: OutlineEffect | undefined;
  let graphics: Generator<GpuJob> | undefined;
  let model: THREE.SkinnedMesh | undefined;
  let animation = 0;
  let prepared = false;
  let settlingPhysics = false;
  let resizePending = true;
  let ready = false;
  let hovered = false;
  let lastInteraction = performance.now();
  let lastFrame = 0;
  let nextCappedFrame = 0;
  let lastShot: string | undefined;
  let elapsed = 0;
  let drewSpeech = false;
  let callbacks = 0;
  let frames = 0;
  let physicsSteps = 0;

  function recordActivity(active: boolean, released = false) {
    performance.mark('easel:stage:activity', { detail: {
      active, released, fpsLimit: state.fpsLimit ?? null, callbacks, frames, physicsSteps, loadId,
    } });
  }

  function profile<T>(phase: string, run: () => T): T {
    if (ready) return run();
    const start = performance.now();
    try {
      return run();
    } finally {
      performance.measure('easel:stage:' + phase, { start, detail: { timeline: state.timeline } });
    }
  }

  function fail(cause: unknown) {
    if (abort.signal.aborted) return;
    stop();
    relayTimings(observer.takeRecords());
    reply({ kind: 'error', ...errorDetails(cause) });
  }

  function withStance<T>(run: () => T): T {
    if (!camera || !yaw) return run();
    const { foot } = camera;
    pivotOffset.copy(foot).applyAxisAngle(vertical, yaw);
    display.position.copy(foot).sub(pivotOffset);
    display.rotation.y = yaw;
    display.updateMatrixWorld(true);
    try { return run(); }
    finally {
      // Ammo 每步继续使用中立模型坐标，命中检测和画面使用同一偏转。
      display.rotation.y = 0;
      display.position.set(0, 0, 0);
      display.updateMatrixWorld(true);
    }
  }

  function render(now: number) {
    if (!renderer || !camera || !outline) return;
    const delta = lastFrame ? Math.min((now - lastFrame) / 1000, .1) : 0;
    lastFrame = now;
    elapsed += delta;
    const shot = state.framing ?? (now - lastInteraction >= 45000 ? 'half' : 'bust');
    camera.setShot(shot, now);
    if (shot !== lastShot) {
      performance.mark('easel:stage:shot', { detail: { shot } });
      lastShot = shot;
    }
    camera.update(now);
    if (!ready || delta > 0 || touchFeedback.length) performanceRig?.update(now, elapsed, delta, pointer, state, -yaw);
    if (physics && delta > 0) {
      physics.step(delta);
      physicsSteps++;
    }
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    renderer.clear();
    if (landscape) {
      profile('landscape', () => landscape!.render(renderer!, now, state.reducedMotion));
      renderer.clearDepth();
    }
    profile('model-render', () => withStance(() => (eco ? renderer! : outline!).render(scene, camera!.camera)));
    frames++;
    const speaking = state.pipeline === 'speaking';
    if (ready && (drewSpeech ? !speaking : !!performanceRig?.lipDriven)) {
      drewSpeech = speaking;
      performance.mark('easel:stage:lip-frame', { detail: { speaking, lipDriven: !!performanceRig?.lipDriven,
        renderedAt: performance.timeOrigin + performance.now() } });
    }
    if (touchFeedback.length) {
      const renderedAt = performance.timeOrigin + performance.now();
      for (const detail of touchFeedback) performance.mark('easel:stage:touch-feedback', {
        detail: { ...detail, renderedAt },
      });
      touchFeedback.length = 0;
      for (const touch of touchReports) reply({ kind: 'touch', touch });
      touchReports.length = 0;
    }
  }

  function captureFirstFrame() {
    return createImageBitmap(canvas).then(snapshot => {
      if (abort.signal.aborted) {
        snapshot.close();
        return;
      }
      performance.mark('easel:stage:resources', { detail: {
        url, geometries: renderer!.info.memory.geometries, textures: renderer!.info.memory.textures,
      } });
      relayTimings(observer.takeRecords());
      reply({ kind: 'ready', snapshot }, [snapshot]);
    });
  }

  function tick(now: number) {
    callbacks++;
    animation = 0;
    if (!state.active || abort.signal.aborted) return;
    try {
      if (graphics) {
        if (resizePending) profile('resize', () => resize(now));
        const end = performance.now() + 4;
        do {
          const next = graphics.next();
          if (next.done) {
            graphics = undefined;
            break;
          }
          const [phase, run] = next.value;
          profile(phase, run);
          if (phase === 'upload-texture' || phase.startsWith('landscape-')) break;
        } while (performance.now() < end);
      } else if (settlingPhysics) {
        settlingPhysics = !profile('physics-prepare', () => physics!.prepareFrame());
      } else {
        // Ammo 在原始 PMX 姿态中构建关节，预热完再放下手臂。
        if (!ready && model) profile('arm-pose', () => relaxArms(model!, rig?.arm_spread));
        const engaged = hovered || state.pipeline === 'speaking' || state.pipeline === 'listening' || state.pipeline === 'vad_active';
        const interval = 1000 / (state.fpsLimit ?? (engaged ? 60 : 30));
        const due = state.fpsLimit ? now >= nextCappedFrame - 1 : resizePending || now - lastFrame >= interval - 1;
        if (!ready || due) {
          if (resizePending) profile('resize', () => resize(now));
          render(now);
          // 以固定周期推进时钟，避免刷新率不整除时逐帧丢掉剩余时间。
          if (state.fpsLimit) nextCappedFrame = Math.max(nextCappedFrame, now - interval / 2) + interval;
        }
        if (!ready) {
          ready = true;
          void captureFirstFrame().catch(fail);
        }
      }
    } catch (error) {
      fail(error);
      return;
    }
    animation = scope.requestAnimationFrame(tick);
  }

  function synchronize() {
    if (animation) scope.cancelAnimationFrame(animation);
    animation = 0;
    lastFrame = 0;
    nextCappedFrame = 0;
    if (prepared && state.active && !abort.signal.aborted) animation = scope.requestAnimationFrame(tick);
  }

  function resize(now: number) {
    if (!renderer || !camera) return;
    resizePending = false;
    const { width, height, pixelRatio } = size;
    const density = rig?.portrait && !eco && !transparent
      ? Math.max(pixelRatio, Math.min(1.5, Math.sqrt(1250000 / (width * height)))) : pixelRatio;
    renderer.setDrawingBufferSize(width, height, density);
    landscape?.resize(canvas.width, canvas.height);
    camera.resize(width, height, now, !ready);
  }

  function contextLost(event: Event) {
    event.preventDefault();
    const reason = (event as WebGLContextEvent).statusMessage;
    fail(new Error('显卡上下文丢失' + (reason ? '：' + reason : '')));
  }

  async function initialize() {
    renderer = profile('renderer', () => new THREE.WebGLRenderer({ canvas, antialias: true, alpha: transparent || eco, stencil: !!rig?.portrait && !eco }));
    if (transparent || eco) renderer.setClearColor(0, 0);
    renderer.autoClear = false;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
      throw new Error('3D 着色器编译失败：' + [gl.getProgramInfoLog(program),
        gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)].filter(Boolean).join('\n'));
    };
    if (!transparent && !eco) {
      landscape = new Landscape();
      landscape.setTimeline(state.timeline, state.themeId);
      if (rig?.portrait?.backdrop) await landscape.loadBackdrop(url, rig.portrait.backdrop, abort.signal);
    }
    const loaded = await loadModelWithId(url, abort.signal, fraction => {
      if (!abort.signal.aborted) reply({ kind: 'progress', fraction });
    }, loadId);
    if (abort.signal.aborted) {
      loaded.dispose();
      return;
    }
    disposeModel = loaded.dispose;
    model = loaded.mesh;
    const data = readPhysicsData(model);
    if (data) {
      const ammoAt = performance.now();
      await ensureAmmoLoaded(abort.signal);
      performance.measure('easel:stage:ammo-load', { start: ammoAt, detail: { timeline: state.timeline } });
      abort.signal.throwIfAborted();
      physics = new StagePhysics(loaded.mesh, data);
      settlingPhysics = true;
    }
    const portrait = rig?.portrait ? await loadPortrait(url, rig.portrait, loaded.mesh, rig.bone_aliases?.head, abort.signal) : undefined;
    restoreAppearance = profile('appearance', () => createAppearance(loaded.mesh, state.timeline, state.themeId, eco, portrait));
    display.add(loaded.mesh);
    camera = profile('framing', () => new CameraFraming(loaded.mesh, rig?.bone_aliases, rig?.portrait?.bust));
    performanceRig = new StagePerformance(model, loaded.morphs, camera, rig, abort.signal, fail);
    if (motionManifestUrl) {
      const manifestUrl = new URL(motionManifestUrl, scope.location.href).href;
      const manifest = await MotionManifest.load(manifestUrl, abort.signal);
      await performanceRig.prepareManifest(manifest, state.timeline);
      abort.signal.throwIfAborted();
    }
    modelHit = new ModelHit(model, camera.height, rig?.bone_aliases);
    lighting = new StageLighting(scene, camera.box, camera.foot, camera.height, transparent);
    lighting.setTimeline(state.timeline, eco, state.themeId);
    outline = new OutlineEffect(renderer, { defaultThickness: .0022, defaultColor: [.16, .17, .23] });
    outline.autoClear = false;
    graphics = prepareGraphics(renderer, scene, camera.camera, loaded.mesh, outline, landscape);
    camera.setShot(state.framing ?? 'bust', performance.now(), true);
    prepared = true;
    synchronize();
  }

  function stop() {
    abort.abort();
    touches.reset();
    if (animation) scope.cancelAnimationFrame(animation);
    animation = 0;
  }

  async function release() {
    stop();
    recordActivity(false, true);
    relayTimings(observer.takeRecords());
    canvas.removeEventListener('webglcontextlost', contextLost);
    observer.disconnect();
    try {
      await initialization;
      physics?.dispose();
      restoreAppearance?.();
      disposeModel?.();
      lighting?.dispose();
      landscape?.dispose();
      scene.clear();
    } finally {
      try {
        renderer?.dispose();
      } finally {
        renderer?.forceContextLoss();
      }
    }
  }

  canvas.addEventListener('webglcontextlost', contextLost);
  const initialization = initialize().catch(fail);
  function receive(command: Exclude<SceneCommand, SceneInit | { kind: 'dispose' }>) {
    if (abort.signal.aborted) return;
    switch (command.kind) {
      case 'state': {
        const previous = state;
        state = command.state;
        if (state.timeline !== previous.timeline) {
          landscape?.setTimeline(state.timeline, state.themeId);
          lighting?.setTimeline(state.timeline, eco, state.themeId);
        }
        if (state.active !== previous.active) {
          if (!state.active) {
            touches.reset();
            touchFeedback.length = 0;
            touchReports.length = 0;
          }
          synchronize();
        } else if (state.fpsLimit !== previous.fpsLimit) {
          nextCappedFrame = state.fpsLimit ? lastFrame + 1000 / state.fpsLimit : 0;
        }
        if (state.active !== previous.active || state.fpsLimit !== previous.fpsLimit) recordActivity(state.active);
        if (!state.active && state.pauseToken && (previous.active || previous.pauseToken !== state.pauseToken)) {
          reply({ kind: 'paused', token: state.pauseToken });
        }
        break;
      }
      case 'size':
        size = command.size;
        resizePending = true;
        break;
      case 'move':
        pointer.set(command.x, command.y);
        lastInteraction = performance.now();
        break;
      case 'hover':
        hovered = command.hovered;
        if (hovered) lastInteraction = performance.now();
        else pointer.set(0, 0);
        break;
      case 'interact':
        lastInteraction = performance.now();
        break;
      case 'touch-start': {
        if (!state.active || !ready || !camera) break;
        const zone = withStance(() => modelHit?.pick(command.x, command.y, camera!.camera));
        if (zone) {
          touchX = command.x;
          lastInteraction = performance.now();
          touches.start(command, zone);
        }
        break;
      }
      case 'touch-end':
        if (state.active) touches.end(command.timestamp);
        break;
      case 'touch-drag':
        if (state.active) touches.drag();
        break;
      case 'touch-cancel':
        touches.cancelPress();
        break;
      case 'touch-key':
        if (state.active && ready && modelHit?.hasHead) {
          touchX = 0;
          lastInteraction = performance.now();
          touches.key(command.inputAt, command.timestamp);
        }
        break;
    }
  }
  return { receive, release };
}

let stage: ReturnType<typeof start> | undefined;
scope.onmessage = ({ data }: MessageEvent<SceneCommand>) => {
  if (data.kind === 'init') {
    stage = start(data);
    if (!data.state.active && data.state.pauseToken) reply({ kind: 'paused', token: data.state.pauseToken });
  } else if (data.kind === 'dispose') {
    if (!stage) {
      reply({ kind: 'released' });
      return;
    }
    void stage.release().then(
      () => reply({ kind: 'released' }),
      cause => reply({ kind: 'released', error: errorDetails(cause) }),
    );
    stage = undefined;
  } else stage?.receive(data);
};
