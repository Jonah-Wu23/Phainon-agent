import { useEffect, useState } from 'react';
import { errorText } from '../../shared/protocol';
import type { StageAssets } from '../../shared/protocol';
import { assetUrl } from './avatar-paint';

export type PetState = 'sleep' | 'idle' | 'busy' | 'attention' | 'celebrate' | 'dizzy' | 'heart';
export type PetPack = NonNullable<StageAssets['composer_pet']>;

type Decoder = {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  decode(options: { frameIndex: number }): Promise<{ image: VideoFrame }>;
  close(): void;
};
declare const ImageDecoder: undefined | (new (options: { data: ArrayBuffer; type: string; preferAnimation: boolean }) => Decoder);

export interface PetClip {
  frames: { bitmap: ImageBitmap; duration: number; offsetY: number }[];
  width: number;
  height: number;
  duration: number;
}

function waitForIdle(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted) { resolve(); return; }
    const id = window.requestIdleCallback(done, { timeout: 350 });
    signal.addEventListener('abort', done, { once: true });
    function done() {
      window.cancelIdleCallback(id);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}

async function openGif(url: string, signal: AbortSignal) {
  if (typeof ImageDecoder !== 'function') throw new Error('此窗口不支持 ImageDecoder');
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + response.statusText + '：' + decodeURI(url));
  const data = await response.arrayBuffer();
  signal.throwIfAborted();
  return new ImageDecoder({ data, type: 'image/gif', preferAnimation: true });
}

export async function decodePetGif(source: string, signal: AbortSignal, publishPoster?: (clip: PetClip) => void): Promise<PetClip> {
  const decoder = await openGif(source, signal);
  const decoded: { image: VideoFrame; duration: number; bottom: number }[] = [];
  const frames: PetClip['frames'] = [];
  try {
    await decoder.tracks.ready;
    const frameCount = decoder.tracks.selectedTrack?.frameCount;
    if (!frameCount) throw new Error('宠物 GIF 没有可解码的帧：' + source);
    if (frameCount > 256) throw new Error('宠物 GIF 帧数超过 256：' + source);
    const surface = new OffscreenCanvas(1, 1);
    const ctx = surface.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建宠物画布');
    let left = Infinity; let top = Infinity; let right = 0; let bottom = 0;
    for (let index = 0; index < frameCount; index++) {
      if (index > 0) await waitForIdle(signal);
      signal.throwIfAborted();
      const { image } = await decoder.decode({ frameIndex: index });
      const duration = (image.duration || 100_000) / 1000;
      const frame = { image, duration, bottom: 0 };
      decoded.push(frame);
      const { displayWidth: width, displayHeight: height } = image;
      if (width * height * frameCount > 16_000_000) throw new Error('宠物 GIF 解码像素超出上限：' + source);
      if (surface.width !== width) surface.width = width;
      if (surface.height !== height) surface.height = height;
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(image, 0, 0);
      const alpha = ctx.getImageData(0, 0, width, height).data;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (!alpha[(y * width + x) * 4 + 3]) continue;
          if (x < left) left = x;
          if (y < top) top = y;
          if (x >= right) right = x + 1;
          frame.bottom = y + 1;
        }
      }
      bottom = Math.max(bottom, frame.bottom);
      if (index === 0 && publishPoster && right > left && bottom > top) {
        const bitmap = await createImageBitmap(image, left, top, right - left, bottom - top);
        publishPoster({ frames: [{ bitmap, duration, offsetY: 0 }], width: right - left, height: bottom - top, duration });
      }
    }
    if (right <= left || bottom <= top) throw new Error('宠物 GIF 所有帧均为透明：' + source);
    for (const frame of decoded) {
      signal.throwIfAborted();
      const { image, duration } = frame;
      const bitmap = await createImageBitmap(image, left, top, right - left, bottom - top);
      // 保留整段动画的裁切尺寸，只将这一帧的脚底移到画布底边。
      frames.push({ bitmap, duration, offsetY: bottom - frame.bottom });
    }
    return { frames, width: right - left, height: bottom - top, duration: frames.reduce((sum, frame) => sum + frame.duration, 0) };
  } catch (cause) {
    frames.forEach(({ bitmap }) => bitmap.close());
    throw cause;
  } finally {
    decoded.forEach(({ image }) => image.close());
    decoder.close();
  }
}

interface PetFrames {
  key: string;
  poster?: PetClip;
  clips?: ReadonlyMap<string, PetClip>;
  error?: string;
}

export function usePetFrames(pack?: PetPack | null): PetFrames | undefined {
  const key = pack && JSON.stringify(pack.states);
  const [result, setResult] = useState<PetFrames>();
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const { signal } = controller;
    const owned = new Set<ImageBitmap>();
    function own(clip: PetClip) {
      for (const { bitmap } of clip.frames) {
        if (signal.aborted) bitmap.close();
        else owned.add(bitmap);
      }
    }
    const states = JSON.parse(key) as PetPack['states'];
    const idle = states.idle?.[0];
    async function load() {
      const urls = [...new Set([idle, ...Object.values(states).flat()].filter(url => url !== undefined))];
      const clips = new Map<string, PetClip>();
      for (const url of urls) {
        await waitForIdle(signal);
        signal.throwIfAborted();
        const source = assetUrl(url);
        if (!source) throw new Error('无效的宠物素材地址：' + url);
        const clip = await decodePetGif(source, signal, url === idle ? poster => {
          own(poster);
          if (!signal.aborted) setResult({ key: key!, poster });
        } : undefined);
        own(clip);
        clips.set(url, clip);
      }
      if (!signal.aborted) setResult({ key: key!, clips });
    }
    void load().catch(cause => {
      if (!signal.aborted) setResult(previous => ({ key, poster: previous?.key === key ? previous.poster : undefined, error: errorText(cause) }));
    });
    return () => { controller.abort(); owned.forEach(bitmap => bitmap.close()); };
  }, [key]);
  return key && result?.key === key ? result : undefined;
}
