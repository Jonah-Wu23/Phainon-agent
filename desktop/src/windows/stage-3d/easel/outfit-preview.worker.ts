import * as THREE from 'three';
import { loadModel } from '../model/load';
import { createAppearance, StageLighting } from '../scene/appearance';
import { CameraFraming, relaxArms } from '../scene/framing';

export interface PreviewJob {
  url: string;
  timeline: string;
  aliases?: Record<string, string>;
  armSpread?: number;
}
export type PreviewReply = { url: string; image: string } | { url: string; error: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const WIDTH = 132;
const HEIGHT = 156;

async function render(job: PreviewJob): Promise<Blob> {
  const loaded = await loadModel(job.url, new AbortController().signal, () => {});
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(job.timeline === 'v36_khaslana' ? '#323047' : '#d5ddd9');
  scene.add(loaded.mesh);
  const restore = createAppearance(loaded.mesh, job.timeline);
  const framing = new CameraFraming(loaded.mesh, job.aliases);
  relaxArms(loaded.mesh, job.armSpread);
  framing.resize(WIDTH, HEIGHT, 0, true);
  framing.setShot('half', 0, true);
  const lighting = new StageLighting(scene, framing.box, framing.foot, framing.height);
  lighting.setTimeline(job.timeline);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setSize(WIDTH, HEIGHT, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  try {
    renderer.render(scene, framing.camera);
    return await canvas.convertToBlob({ type: 'image/webp', quality: .88 });
  } finally {
    lighting.dispose();
    restore();
    loaded.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

scope.onmessage = async ({ data }: MessageEvent<PreviewJob[]>) => {
  for (const job of data) {
    let result: PreviewReply;
    try { result = { url: job.url, image: new FileReaderSync().readAsDataURL(await render(job)) }; }
    catch (cause) { result = { url: job.url, error: cause instanceof Error ? cause.message : String(cause) }; }
    scope.postMessage(result);
  }
};
