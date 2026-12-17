import { AnimationMixer, LoopOnce, LoopRepeat, type AnimationAction, type AnimationClip, type SkinnedMesh } from 'three';
import { MMDLoader } from 'three/addons/loaders/MMDLoader.js';
import { MMDParser } from 'three/addons/libs/mmdparser.module.js';

interface AnimationBuilder { build(vmd: object, mesh: SkinnedMesh): AnimationClip }

export class StageVmd {
  private readonly mixer: AnimationMixer;
  private readonly clips = new Map<string, Promise<AnimationClip>>();
  private readonly loader = new MMDLoader();
  private playing?: AnimationAction;
  private requested?: { url: string; repeat: boolean; revision: number };
  private pending?: { clip: AnimationClip; repeat: boolean; revision: number };
  private baseline?: string;
  private revision = 0;

  constructor(private readonly mesh: SkinnedMesh, private readonly signal: AbortSignal,
    private readonly fail: (error: unknown) => void) {
    this.mixer = new AnimationMixer(mesh);
    this.mixer.addEventListener('finished', ({ action }) => {
      if (action === this.playing) this.restore();
    });
  }

  setBaseline(url: string | undefined) {
    if (url === this.baseline) return;
    this.baseline = url;
    if (!this.requested || this.requested.repeat) this.restore();
  }

  play(url: string) {
    this.request(url, false);
  }

  preload(url: string) {
    let clip = this.clips.get(url);
    if (!clip) {
      clip = this.load(url);
      this.clips.set(url, clip);
    }
    return clip;
  }

  restore() {
    if (this.baseline) {
      this.request(this.baseline, true);
      return;
    }
    this.requested = undefined;
  }

  update(delta: number) {
    if (!this.requested && this.playing) {
      this.playing.stop();
      this.playing = undefined;
    }
    const pending = this.pending;
    this.pending = undefined;
    if (pending && this.requested?.revision === pending.revision) {
      // 先恢复旧片段的骨骼和 Morph，让未被新片段使用的轨道回到基础姿态。
      this.playing?.stop();
      this.playing = this.mixer.clipAction(pending.clip).reset()
        .setLoop(pending.repeat ? LoopRepeat : LoopOnce, pending.repeat ? Infinity : 1).play();
    }
    this.mixer.update(delta);
  }

  private request(url: string, repeat: boolean) {
    const revision = ++this.revision;
    this.requested = { url, repeat, revision };
    void this.preload(url).then(value => {
      if (this.signal.aborted || this.requested?.revision !== revision) return;
      this.pending = { clip: value, repeat, revision };
    }).catch(error => { if (!this.signal.aborted) this.fail(error); });
  }

  private async load(url: string): Promise<AnimationClip> {
    const response = await fetch(url, { signal: this.signal });
    if (!response.ok) throw new Error('VMD 请求失败：' + response.status + ' ' + url);
    const vmd = new MMDParser.Parser().parseVmd(await response.arrayBuffer(), true);
    const clip = (this.loader.animationBuilder as AnimationBuilder).build(vmd, this.mesh);
    if (!clip.tracks.length) throw new Error('VMD 没有当前模型可用的轨道：' + url);
    return clip;
  }
}
