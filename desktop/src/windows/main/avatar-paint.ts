type FaceCrop = readonly [centerX: number, centerY: number, sideInImageHeights: number];
type Recipe = readonly [file: string, crop: FaceCrop, gain?: number];

// 以原图中的脸为中心取正方形，让双眼和下巴落在头像开口内。
const PORTRAITS = {
  pre34: {
    neutral: ['1735561133220.png', [.740, .478, .397]],
    happy: ['精选15/06_官方插画_捧礼盒微笑.png', [.498, .467, .400]],
    gentle: ['精选15/05_官方CG_麦田持书.jpg', [.397, .426, .405]],
    focused: ['Screenshot_2024-12-30-01-10-24-320_tv.danmaku.bil.jpg', [.541, .358, .459]],
    surprised: ['屏幕截图 2025-06-29 154057.png', [.551, .503, .805]],
    sad: ['精选15/08_官方角色海报_带名字.jpg', [.536, .422, .405], 1.12],
    worried: ['精选15/15_正脸特写_银发蓝眼.png', [.525, .434, .485]],
  },
  v36_khaslana: {
    neutral: ['精选15/11_游戏CG_金瞳胸像.jpg', [.529, .419, .463], 1.04],
    happy: ['屏幕截图 2025-07-25 192046.png', [.500, .419, .485], 1.04],
    gentle: ['Screenshot_2025-01-03-01-57-05-320_tv.danmaku.bil.jpg', [.657, .468, .413], 1.08],
    focused: ['精选15/10_官方千星纪游_异瞳与水晶剑.png', [.508, .603, .579], 1.02],
    surprised: ['屏幕截图 2025-06-29 154155.png', [.446, .467, .840], 1.03],
    sad: ['屏幕截图 2025-07-25 192416.png', [.675, .370, .400]],
    worried: ['屏幕截图 2025-07-25 192203.png', [.500, .632, .529], 1.24],
  },
} as const satisfies Record<string, Record<string, Recipe>>;

export type PortraitTimeline = keyof typeof PORTRAITS;
export type Emotion = keyof typeof PORTRAITS.pre34;
export type PortraitSize = 36 | 44 | 96;

export function officialPortraitRecipes(timeline: PortraitTimeline): Readonly<Record<Emotion, Recipe>> {
  return PORTRAITS[timeline];
}

export function assetUrl(source: string) {
  const url = URL.parse(source);
  if (!url || url.protocol !== 'phainon-asset:' || url.host !== 'localhost'
    || !/^\/(characters|bundled|backdrops)\//.test(url.pathname)
    || url.search || url.hash || url.username || url.password) return;
  return navigator.userAgent.includes('Windows') ? 'http://phainon-asset.localhost' + url.pathname : url.href;
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('phainon-avatar-art', 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('portraits'); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function cachedPortrait(key: string, generate: () => Promise<Blob>): Promise<ImageBitmap> {
  const db = await database();
  try {
    const saved = await new Promise<Blob | undefined>((resolve, reject) => {
      const read = db.transaction('portraits').objectStore('portraits').get(key);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
    if (saved) return await createImageBitmap(saved);
    const image = await generate();
    await new Promise<void>((resolve, reject) => {
      const save = db.transaction('portraits', 'readwrite');
      save.objectStore('portraits').put(image, key);
      save.oncomplete = () => resolve();
      save.onabort = () => reject(save.error);
    });
    return await createImageBitmap(image);
  } finally {
    db.close();
  }
}

export async function renderPortrait(recipe: Recipe, original: Blob, size: PortraitSize): Promise<Blob> {
  const [, crop, gain = 1] = recipe;
  const image = await createImageBitmap(original);
  const surface = new OffscreenCanvas(size, size);
  const ctx = surface.getContext('2d', { willReadFrequently: true });
  if (!ctx) { image.close(); throw new Error('无法创建头像画布'); }
  const [centerX, centerY, sideInImageHeights] = crop;
  const side = Math.min(image.width, sideInImageHeights * image.height);
  const left = Math.max(0, Math.min(image.width - side, centerX * image.width - side / 2));
  const top = Math.max(0, Math.min(image.height - side, centerY * image.height - side / 2));
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, left, top, side, side, 0, 0, size, size);
  image.close();
  const sampled = ctx.getImageData(0, 0, size, size);
  for (let offset = 0; offset < sampled.data.length; offset += 4) {
    sampled.data[offset] = sampled.data[offset]! * gain;
    sampled.data[offset + 1] = sampled.data[offset + 1]! * gain;
    sampled.data[offset + 2] = sampled.data[offset + 2]! * gain;
  }
  ctx.putImageData(sampled, 0, 0);
  const compact = size !== 96;
  ctx.globalAlpha = compact ? .10 : .28;
  const radius = compact ? .9 : 2;
  for (let row = 0; row < size; row += 2) {
    for (let col = (row / 2) % 2; col < size; col += 2) {
      const offset = (row * size + col) * 4;
      const [r, g, b, a] = sampled.data.subarray(offset, offset + 4);
      if (!a) continue;
      ctx.fillStyle = 'rgb(' + r + ' ' + g + ' ' + b + ' / ' + a / 255 + ')';
      ctx.beginPath();
      ctx.ellipse(col + .5, row + .5, radius, compact ? .65 : 1, ((col + 2 * row) % 9 - 4) * .16, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  return surface.convertToBlob({ type: 'image/png' });
}

const portraits = new Map<string, Promise<ImageBitmap>>();

export function portraitRecipe(timeline: PortraitTimeline, emotion: Emotion): Recipe {
  return PORTRAITS[timeline][emotion];
}

export function officialPortrait(timeline: PortraitTimeline, emotion: Emotion, size: PortraitSize) {
  const recipe = portraitRecipe(timeline, emotion);
  const [file] = recipe;
  const key = JSON.stringify(['face-v3', timeline, recipe, size]);
  const previous = portraits.get(key);
  if (previous) return previous;
  const path = file.split('/').map(encodeURIComponent).join('/');
  const source = assetUrl('phainon-asset://localhost/backdrops/' + path);
  if (!source) throw new Error('无效的官图地址：' + file);
  const result = fetch(source).then(async response => {
    if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + response.statusText + '：' + decodeURI(source));
    const original = await response.blob();
    const digest = await crypto.subtle.digest('SHA-256', await original.arrayBuffer());
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    return cachedPortrait(key + ':' + fingerprint, () => renderPortrait(recipe, original, size));
  });
  portraits.set(key, result);
  void result.catch(() => { portraits.delete(key); });
  return result;
}
