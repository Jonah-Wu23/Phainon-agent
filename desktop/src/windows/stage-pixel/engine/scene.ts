import { stationAt, verifyChoreography, type Choreography, type DirectorRoom, type DirectorSprite } from '../brain/director';
import type { Routines } from '../brain/life';
import type { RoomHotspot } from '../interaction/StageInteractions';
import { Container, ImageSource, Rectangle, Sprite, Spritesheet, Texture, TilingSprite } from 'pixi.js';
import type { Application, SpritesheetData } from 'pixi.js';

export interface SceneState {
  x: number;
  y: number;
  action: string;
  time: number;
  lookAt?: { x: number; y: number };
  companionSleep?: boolean;
  actionTime?: number;
  actionFrame?: "first" | "last";
  timeline: string;
  period: string;
  flip: boolean;
}

export interface CharacterAtlas {
  manifestUrl: string;
  imageUrl?: string;
}

interface RoomSprite {
  frame: string;
  x: number;
  y: number;
  width: number;
  height: number;
  sortY?: number;
}

interface ExtensionTile {
  frame: string;
  tileWidth: number;
  tileHeight: number;
}

interface RoomManifest extends DirectorRoom {
  name: string;
  timeline: string;
  assistant: { rig: 'ancient_machine' | 'atlas'; atlas: string; furniture: string; signal: string;
    perches?: { x: number; y: number }[] };
  companion: { idle: string; sleep: string; x: number; y: number; animateSleep?: boolean; steps?: number };
  ambient: { frame: string; fps?: number }[];
  frontEdges?: Record<string, number>;
  lamp: { x: number; y: number };
  hotspots: Record<string, RoomHotspot>;
  world: { width: number; height: number };
  layers: ({ id: string; kind: 'static' | 'depth'; sprites: RoomSprite[]; blendMode?: 'add' }
    | { id: string; kind: 'extensions' })[];
  camera: DirectorRoom['camera'] & { extensions: Record<'top' | 'bottom' | 'left' | 'right', ExtensionTile> };
}

export interface PixelScene {
  room: RoomManifest;
  sprite: DirectorSprite;
  customSprite?: DirectorSprite;
  choreography: Choreography;
  routines: Routines;
  world: Container;
  entities: Container;
  roomLayer: Container;
  furnishings: Container[];
  character: Sprite;
  companion: Sprite;
  tablet: Sprite;
  machine: { container: Container; body: Sprite; runes: Sprite; atlas: Spritesheet };
  update(state: SceneState): void;
  destroy(): void;
}

const EXTENSION_MARGIN = 256;

async function fetchResource(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`像素工坊素材加载失败：${url}（HTTP ${response.status}）`);
  return response;
}

async function loadJson<T>(url: string): Promise<T> {
  return (await fetchResource(url)).json();
}

export function frame(atlas: Spritesheet, key: string): Texture {
  const texture = atlas.textures[key];
  if (!texture) throw new Error(`图集 ${atlas.data.meta.image} 缺少帧：${key}`);
  return texture;
}

export function animationFrame(frames: Texture[] | undefined, time: number, fps: number): Texture | undefined {
  if (!frames?.length) return undefined;
  return frames[Math.floor(Math.max(0, time) * fps) % frames.length];
}

function place(sprite: Sprite, config: RoomSprite): void {
  sprite.anchor.set(0);
  sprite.position.set(config.x, config.y);
  sprite.setSize(config.width, config.height);
  sprite.zIndex = config.sortY ?? config.y + config.height;
}

function addExtensions(layer: Container, room: RoomManifest, atlas: Spritesheet): void {
  const { width, height } = room.world;
  const { top, bottom, left, right } = room.camera.extensions;
  const margin = EXTENSION_MARGIN;

  function add(tile: ExtensionTile, x: number, y: number, w: number, h: number): void {
    const texture = frame(atlas, tile.frame);
    const sprite = new TilingSprite({ texture, width: w, height: h, roundPixels: true });
    sprite.position.set(x, y);
    sprite.tileScale.set(tile.tileWidth / texture.width, tile.tileHeight / texture.height);
    // 从室内边缘拼接；裁去顶部和左侧最外一块不完整的砖片。
    sprite.tilePosition.set(x < 0 ? -x % tile.tileWidth : 0, y < 0 ? -y % tile.tileHeight : 0);
    layer.addChild(sprite);
  }

  add(top, -margin, -margin, width + 2 * margin, margin);
  add(bottom, -margin, height, width + 2 * margin, margin);
  add(left, -margin, 0, margin, height);
  add(right, width, 0, margin, height);
}

export async function createScene(
  app: Application,
  bundled: (path: string) => string,
  customCharacter?: CharacterAtlas,
  characterId = 'phainon',
): Promise<PixelScene> {
  const roomRoot = `characters/${characterId}/workshop/`;
  const characterRoot = `characters/${characterId}/pixel/`;
  const [room, roomData, actorData, choreography, routines, customData] = await Promise.all([
    loadJson<RoomManifest>(bundled(roomRoot + 'room.json')),
    loadJson<SpritesheetData>(bundled(roomRoot + 'room-atlas.json')),
    loadJson<SpritesheetData & DirectorSprite>(bundled(characterRoot + 'sprite.json')),
    loadJson<Choreography>(bundled(roomRoot + 'choreography.json')),
    loadJson<Routines>(bundled(roomRoot + 'routines.json')),
    customCharacter && loadJson<SpritesheetData & DirectorSprite>(customCharacter.manifestUrl),
  ]);
  verifyChoreography(room, actorData, choreography, routines);
  const assistantData = await loadJson<SpritesheetData>(bundled(roomRoot + room.assistant.atlas));
  const specs = [
    { data: roomData, url: bundled(roomRoot + roomData.meta.image) },
    { data: assistantData, url: bundled(roomRoot + assistantData.meta.image) },
    { data: actorData, url: bundled(characterRoot + actorData.meta.image) },
  ];
  if (customCharacter && customData) {
    const image = customCharacter.imageUrl ?? customData.meta.image;
    if (!image) throw new Error(`角色图集缺少图片路径：${customCharacter.manifestUrl}`);
    const base = new URL(customCharacter.manifestUrl, document.baseURI);
    specs.push({ data: customData, url: new URL(image, base).href });
  }
  const urls = [...new Set(specs.map(({ url }) => url))];
  const images = new Map(await Promise.all(urls.map(async url =>
    [url, await (await fetchResource(url)).blob()] as const,
  )));

  const world = new Container({ label: 'pixel-room' });
  const sources = new Map<string, ImageSource>();
  const sheets: Spritesheet[] = [];
  const slicedTextures: Texture[] = [];

  function destroy(): void {
    world.destroy({ children: true });
    for (const texture of slicedTextures) texture.destroy();
    for (const sheet of sheets) sheet.destroy();
    for (const source of sources.values()) {
      const image = source.resource;
      source.destroy();
      if (image instanceof ImageBitmap) image.close();
    }
  }

  let attached = false;
  try {
    for (const [url, blob] of images) {
      const resource = await createImageBitmap(blob);
      sources.set(url, new ImageSource({ resource, scaleMode: 'nearest' }));
    }
    function parse(index: number): Spritesheet {
      const { data, url } = specs[index]!;
      const sheet = new Spritesheet({ texture: sources.get(url)!, data });
      sheets.push(sheet);
      sheet.parseSync();
      return sheet;
    }
    const roomAtlas = parse(0);
    const assistantAtlas = parse(1);
    const actorAtlas = parse(2);
    const customAtlas = customData ? parse(3) : undefined;
    const layers = new Map<string, Container>();
    const sprites = new Map<string, Sprite>();
    const furnishings: Container[] = [];
    const machineContainer = new Container({ label: 'machine' });
    const ancient = room.assistant.rig === 'ancient_machine';
    const machineBody = new Sprite(ancient ? frame(assistantAtlas, 'machine') : frame(assistantAtlas, 'board'));
    const machineRunes = new Sprite({ texture: ancient ? frame(assistantAtlas, 'machine_runes') : Texture.EMPTY, blendMode: 'add' });
    machineBody.anchor.set(0);
    machineRunes.anchor.set(0);
    machineContainer.addChild(machineBody, machineRunes);

    for (const config of room.layers) {
      const layer = new Container({ label: config.id, sortableChildren: config.kind === 'depth' });
      layers.set(config.id, layer);
      world.addChild(layer);
      if (config.kind === 'extensions') {
        addExtensions(layer, room, roomAtlas);
        furnishings.push(layer);
        continue;
      }
      for (const item of config.sprites) {
        if (item.frame === room.assistant.furniture) {
          machineContainer.position.set(item.x, item.y);
          machineContainer.zIndex = item.sortY ?? item.y + item.height;
          machineBody.setSize(item.width, item.height);
          machineRunes.setSize(item.width, item.height);
          layer.addChild(machineContainer);
          continue;
        }
        const texture = frame(roomAtlas, item.frame);
        const edge = room.frontEdges?.[item.frame];
        if (edge !== undefined) {
          const { x, y, width, height } = texture.frame;
          const cut = item.height * edge / height;
          const rear = new Texture({ source: texture.source, frame: new Rectangle(x, y, width, edge) });
          const front = new Texture({ source: texture.source, frame: new Rectangle(x, y + edge, width, height - edge) });
          slicedTextures.push(rear, front);
          const backSprite = new Sprite({ texture: rear, label: item.frame + '-back' });
          const frontSprite = new Sprite({ texture: front, label: item.frame + '-front' });
          place(backSprite, { ...item, height: cut, sortY: item.y + cut });
          place(frontSprite, { ...item, y: item.y + cut, height: item.height - cut });
          layer.addChild(backSprite, frontSprite);
          furnishings.push(backSprite, frontSprite);
          continue;
        }
        const sprite = new Sprite({ texture, label: item.frame, blendMode: config.blendMode });
        place(sprite, item);
        sprites.set(item.frame, sprite);
        if (config.id === 'entities' || config.id === 'floor_decor' || config.id === 'foreground') furnishings.push(sprite);
        layer.addChild(sprite);
      }
    }

    const entities = layers.get('entities')!;
    const tablet = sprites.get(room.assistant.signal);
    if (!tablet) throw new Error(`工坊缺少交互道具：${room.assistant.signal}`);
    const ambient = room.ambient.map(({ frame: name, fps }) => {
      const sprite = sprites.get(name);
      if (!sprite) throw new Error(`工坊缺少环境图层：${name}`);
      return { name, fps, sprite, base: frame(roomAtlas, name) };
    });
    const idleKey = actorData.animations?.idle_down?.[0];
    if (!idleKey) throw new Error('工坊角色图集缺少待机动画：idle_down');
    const idle = frame(actorAtlas, idleKey);
    const character = new Sprite({ texture: idle, label: 'character', roundPixels: true });
    const pet = room.companion;
    const idlePet = assistantAtlas.animations[pet.idle];
    const sleepingPet = assistantAtlas.animations[pet.sleep];
    if (!idlePet?.length || !sleepingPet?.length) throw new Error('工坊助手图集缺少伙伴动画');
    const companion = new Sprite({ texture: idlePet[0], label: 'companion', roundPixels: true });
    companion.anchor.set(0.5, 1);
    companion.position.set(pet.x, pet.y);
    companion.zIndex = pet.y;
    entities.addChild(companion, character);

    function update({ x, y, action, time, actionTime = time, actionFrame, timeline, period, flip, lookAt, companionSleep }: SceneState): void {
      const variant = `${timeline}_${period}`;
      for (const { name, fps, sprite, base } of ambient) {
        const key = `${name}_${variant}`;
        sprite.texture = fps ? animationFrame(roomAtlas.animations[key], time, fps) ?? base : roomAtlas.textures[key] ?? base;
      }

      const pose = customAtlas?.animations[action] ?? actorAtlas.animations[action] ?? actorAtlas.animations.idle_down;
      const actorFrame = (actionFrame === 'first' ? pose?.[0] : actionFrame === 'last' ? pose?.at(-1)
        : animationFrame(pose, actionTime, 10)) ?? idle;
      character.texture = actorFrame;
      const anchor = actorFrame.defaultAnchor;
      character.anchor.set(anchor?.x ?? 0.5, anchor?.y ?? 46 / 48);
      character.position.set(Math.round(x), Math.round(y));
      const glancing = lookAt && (action.startsWith('idle') || action.startsWith('sit_'));
      character.scale.x = (glancing ? lookAt.x < x : flip) ? -1 : 1;
      character.zIndex = character.y;
      companion.texture = animationFrame(companionSleep ? sleepingPet : idlePet,
        companionSleep && !pet.animateSleep ? 0 : time, 4) ?? companion.texture;
      if (pet.steps) {
        const offset = companionSleep ? 0 : Math.sin(time * 0.9) * pet.steps;
        companion.x = pet.x + Math.round(offset);
        companion.scale.x = companionSleep || Math.cos(time * 0.9) >= 0 ? 1 : -1;
      }
      machineRunes.alpha = 0.18 + 0.1 * Math.sin(time * Math.PI / 3);
    }

    update({ ...stationAt(room, room.anchors.entry), action: 'idle_down', time: 0,
      timeline: room.timeline, period: 'noon', flip: false });
    app.stage.addChild(world);
    attached = true;
    return { room, sprite: actorData, customSprite: customData, choreography, routines, world, entities,
      roomLayer: layers.get('room')!, furnishings, character, companion, tablet, update, destroy,
      machine: { container: machineContainer, body: machineBody, runes: machineRunes, atlas: assistantAtlas } };
  } finally {
    if (!attached) destroy();
  }
}
