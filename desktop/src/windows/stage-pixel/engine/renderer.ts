import 'pixi.js/unsafe-eval';
import { Application, TextureSource } from 'pixi.js';
import type { PixelCue, TimelineId } from '../../../shared/protocol';
import { Camera, viewport } from './camera';
import { paperEdgeMask } from './paper-edge';
import { RoomLighting } from './lighting';
import { createScene, type CharacterAtlas } from './scene';

import { Director } from '../brain/director';
import { WorkshopActors, type AssistantRig, type TabletSignal } from '../actors/workshop';
import { AtlasActors } from '../actors/atlas';
import type { WorkshopStatus } from '../workshop';
import type { InteractionFrame } from '../interaction/StageInteractions';

const idle: PixelCue = { pixel_state: 'IDLE', active_subagents: [], approval: null };
const tabletSignals: Record<string, TabletSignal> = {
  typing: 'draft', listening: 'listen', incoming: 'incoming', thinking: 'think', replying: 'reply',
};
export interface WorkshopPreview {
  picture: OffscreenCanvas;
  fx: number;
  fy: number;
}

interface Signals {
  workshop?: WorkshopStatus;
  onFrame?: (frame: InteractionFrame) => void;
  onError?: (cause: unknown) => void;
  timeline: TimelineId;
  reduced: boolean;
  visible: boolean;
}

function bundled(path: string) {
  const origin = navigator.userAgent.includes('Windows')
    ? 'http://phainon-asset.localhost' : 'phainon-asset://localhost';
  return origin + '/bundled/' + path.split('/').map(encodeURIComponent).join('/');
}

export async function createRenderer(host: HTMLElement, signals: () => Signals, character?: CharacterAtlas,
  resourceUrl = bundled, characterId?: string) {
  TextureSource.defaultOptions.scaleMode = 'nearest';
  const app = new Application();
  await app.init({ preference: 'webgl', resolution: 1, roundPixels: true,
    antialias: false, autoStart: false, sharedTicker: false, backgroundAlpha: 0 });
  const scene = await createScene(app, resourceUrl, character, characterId).catch(error => {
    app.destroy(true, { children: true });
    throw error;
  });
  let actors: AssistantRig;
  try {
    actors = scene.room.assistant.rig === 'ancient_machine' ? new WorkshopActors(scene) : new AtlasActors(scene);
  } catch (error) {
    scene.destroy();
    app.destroy(true, { children: true });
    throw error;
  }
  const lighting = new RoomLighting(scene);
  const camera = new Camera();
  const director = new Director(scene.room, scene.sprite, scene.choreography, scene.routines, scene.customSprite);
  const unsubscribe = signals().workshop?.events.subscribe(event => {
    const status = signals().workshop;
    if (!status || event.payload.conversation_id !== status.session) return;
    if (event.event === 'visual.pixel.state_changed' && event.payload.pixel_state === 'CELEBRATE'
      && status.events.failedTurn(status.session)) return;
    director.ingest(event);
  });
  let nuzzleAt = -Infinity;
  let lastGeometry = '';
  const canvas = app.canvas;
  canvas.style.imageRendering = 'pixelated';
  canvas.style.display = 'block';
  host.append(canvas);
  const narrow = matchMedia('(width < 960px)');
  const measure = () => viewport(host.clientWidth, host.clientHeight, window.devicePixelRatio, narrow.matches);
  let view = measure();
  let time = 0;
  let edgeKey = '';
  let head = { x: 0, y: 0 };
  function drawFrame(dt: number) {
    const { timeline, reduced, workshop, onFrame } = signals();
    const cue = workshop?.events.machineCue(workshop.session, workshop.pixel) ?? idle;
    const state = director.tick(dt, { now: new Date(), timeline, reduced, typing: workshop?.typing, pixelState: cue.pixel_state });
    const { period } = state;
    const era = timeline === 'default' ? scene.room.timeline : timeline;
    if (!reduced) time += dt;
    const feet = { x: Math.round(state.x), y: Math.round(state.y) };
    const origin = camera.update(view, feet, state.focus, dt, reduced);
    const pixelSize = view.scale / view.dpr;
    head = { x: (feet.x - origin.x) * pixelSize, y: (feet.y - 36 - origin.y) * pixelSize };
    scene.world.position.set(-origin.x * view.scale, -origin.y * view.scale);
    scene.update({ ...state, time, timeline: era, period });
    actors.update({ cue, tabletSignal: tabletSignals[state.tablet], tabletActive: state.tablet !== 'idle' }, time, reduced);
    scene.companion.rotation = !reduced && time - nuzzleAt < 0.65 ? Math.sin((time - nuzzleAt) * 14) * 0.12 : 0;
    const owls = actors.owls;
    const key = [cue.pixel_state, origin.x, origin.y, feet.x, feet.y, view.width, view.height, view.scale, view.dpr,
      host.clientWidth, host.clientHeight, scene.companion.x, scene.companion.y,
      ...owls.flatMap(o => [o.id, o.x, o.y])].join(',');
    if (onFrame && key !== lastGeometry) {
      lastGeometry = key;
      onFrame({ name: scene.room.name, hotspots: actors.hotspots(), pixelSize, actor: feet,
        companion: { x: scene.companion.x, y: scene.companion.y }, owls,
        viewport: { width: host.clientWidth, height: host.clientHeight },
        project: rect => ({ x: (rect.x - origin.x) * pixelSize, y: (rect.y - origin.y) * pixelSize,
          width: rect.width * pixelSize, height: rect.height * pixelSize }) });
    }
    lighting.update(era, period, dt, reduced);
    if (canvas.dataset.period !== period) canvas.dataset.period = period;
    if (canvas.dataset.timeline !== era) canvas.dataset.timeline = era;
    if (canvas.dataset.machine !== cue.pixel_state) canvas.dataset.machine = cue.pixel_state;
    if (canvas.dataset.pose !== state.action) canvas.dataset.pose = state.action;
  }
  function renderRoom() {
    if (!host.clientWidth || !host.clientHeight) return false;
    view = measure();
    const width = view.width * view.scale;
    const height = view.height * view.scale;
    if (canvas.width !== width || canvas.height !== height) app.renderer.resize(width, height);
    canvas.style.width = (width / view.dpr) + 'px';
    canvas.style.height = (height / view.dpr) + 'px';
    const key = [view.width, view.height, view.scale, view.dpr, view.narrow].join(':');
    if (key !== edgeKey) {
      edgeKey = key;
      canvas.style.maskImage = paperEdgeMask(view.width, view.height, view.scale / view.dpr, view.narrow);
    }
    scene.world.scale.set(view.scale);
    // 改变画布尺寸会清空缓冲区，在同一帧重画，避免露出画架底层。
    drawFrame(0);
    app.render();
    return true;
  }
  function drawSafely<T>(draw: () => T): T | undefined {
    try { return draw(); }
    catch (cause) {
      app.stop();
      const onError = signals().onError;
      if (!onError) throw cause;
      onError(cause);
    }
  }
  function resizeAndRender() {
    if (signals().visible) drawSafely(renderRoom);
  }
  function capture(): WorkshopPreview | undefined {
    if (!renderRoom()) return;
    const picture = new OffscreenCanvas(host.clientWidth, host.clientHeight);
    const ctx = picture.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    // WebGL 的默认缓冲区在浏览器合成后可能已清空，当场复制已经画好的帧。
    ctx.drawImage(canvas, 0, 0, canvas.width / view.dpr, canvas.height / view.dpr);
    return { picture, fx: head.x / picture.width, fy: head.y / picture.height };
  }
  const observer = new ResizeObserver(resizeAndRender);
  observer.observe(host, { box: 'device-pixel-content-box' });
  narrow.addEventListener('change', resizeAndRender);
  app.ticker.maxFPS = 30;
  app.ticker.remove(app.render, app);
  app.ticker.add(ticker => drawSafely(() => {
    drawFrame(ticker.deltaMS / 1000);
    app.render();
  }));
  return {
    wave: () => director.clickCharacter(),
    nuzzle: () => { nuzzleAt = time; },
    capture: () => drawSafely(capture),
    start: () => { if (!app.ticker.started && drawSafely(renderRoom)) app.start(); },
    stop: () => app.stop(),
    destroy: () => {
      observer.disconnect();
      narrow.removeEventListener('change', resizeAndRender);
      app.stop();
      unsubscribe?.();
      actors.destroy();
      lighting.destroy();
      scene.destroy();
      app.destroy(true, { children: true });
    },
  };
}

export type PixelRenderer = Awaited<ReturnType<typeof createRenderer>>;
