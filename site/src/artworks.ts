import data from './art.json';

export interface Art {
  id: string;
  source: string;
  title: string;
  hour: '清晨' | '正午' | '傍晚' | '黎明' | '黄昏';
  timeline: 'pre34' | 'v36_khaslana';
  fx: number;
  fy: number;
  face: [number, number, number, number];
  sun: [number, number];
  sunAngle: number;
}

export interface Crop { x: number; y: number; width: number; height: number }

export const artworks = data as Art[];
export const galleryOrder = ['anan-white', 'wheat-book', 'guitar-evening', 'crystal-sword', 'burning-field'];

export const artById = (id: string) => {
  const art = artworks.find(item => item.id === id);
  if (!art) throw new Error('Missing artwork: ' + id);
  return art;
};

export const artUrl = (id: string, width: number, ext: 'avif' | 'webp') =>
  import.meta.env.BASE_URL + 'art/' + id + '-' + width + '.' + ext;

export function artSrcset(id: string, ext: 'avif' | 'webp') {
  return [960, 1600, 2400].map(width => artUrl(id, width, ext) + ' ' + width + 'w').join(', ');
}

export function coverCrop(art: Art, width: number, height: number, imageWidth: number, imageHeight: number): Crop {
  const scale = Math.max(width / imageWidth, height / imageHeight);
  const scaledWidth = imageWidth * scale;
  const scaledHeight = imageHeight * scale;
  return {
    x: (width - scaledWidth) * art.fx,
    y: (height - scaledHeight) * art.fy,
    width: scaledWidth,
    height: scaledHeight,
  };
}

export function facePoint(art: Art, crop: Crop, width: number, height: number) {
  const faceX = crop.x + (art.face[0] + art.face[2] / 2) * crop.width;
  const faceY = crop.y + (art.face[1] + art.face[3] / 2) * crop.height;
  return { x: faceX / width, y: faceY / height };
}

export function galleryIds(timeline: 'pre34' | 'v36_khaslana') {
  if (timeline === 'pre34') return galleryOrder;
  const start = galleryOrder.indexOf('crystal-sword');
  return [...galleryOrder.slice(start), ...galleryOrder.slice(0, start)];
}

export const hourTint: Record<Art['hour'], { color: string; alpha: number }> = {
  清晨: { color: '#a8c6c4', alpha: 0.03 },
  正午: { color: '#efcb86', alpha: 0.034 },
  傍晚: { color: '#d88b54', alpha: 0.05 },
  黎明: { color: '#c2b5dc', alpha: 0.035 },
  黄昏: { color: '#cc7849', alpha: 0.055 },
};
