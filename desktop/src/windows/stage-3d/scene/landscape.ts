import * as THREE from 'three';
import type { GpuJob } from './gpu';

const vertexShader = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const landscapeShader = `
varying vec2 vUv;
uniform float uDawn;
uniform float uCourt;
uniform float uLamp;
uniform sampler2D uPainting;
uniform float uPaintingAspect;
uniform float uCloudTime;
uniform vec3 uTimeTint;
uniform float uAspect;
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
    mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float cloud(vec2 p) {
  return noise(p) * .56 + noise(p * 2.03) * .28 + noise(p * 4.01) * .16;
}
vec3 srgbToLinear(vec3 color) {
  color = clamp(color, 0.0, 1.0);
  return mix(pow((color + .055) / 1.055, vec3(2.4)),
    color / 12.92, lessThanEqual(color, vec3(.04045)));
}
vec3 cloudCourt(vec2 uv, vec2 p) {
  vec3 parchment = mix(vec3(.92,.91,.83), vec3(.12,.19,.20), uLamp);
  vec3 sky = parchment + (uv.y - .40) * mix(vec3(.09,.10,.08), vec3(.03,.04,.05), uLamp);
  for (int layer = 0; layer < 3; layer++) {
    float i = float(layer);
    float x = p.x * (2.1 + i * 1.6) + i * 3.3;
    float ridge = .49 - i * .125 + noise(vec2(x, 6.9 - i)) * (.12 + i * .031);
    ridge -= .105 * exp(-pow((uv.x - .52) * 4.8, 2.0));
    float edge = 1.0 - smoothstep(ridge - .006, ridge + .004, uv.y);
    float mist = smoothstep(ridge - .105 + i * .017, ridge, uv.y);
    vec3 pigment = mix(vec3(.47,.65,.61), vec3(.24,.46,.40), i * .45);
    pigment = mix(pigment, vec3(.12,.31,.31), uLamp * .70);
    vec3 ink = mix(pigment, sky, .20 + .32 * (1.0 - mist));
    ink -= vec3(.050,.048,.037) * exp(-abs(uv.y - ridge) * 180.0);
    sky = mix(sky, ink, edge * (.48 + i * .21));
  }
  float veil = cloud(vec2(p.x * 3.4 - uCloudTime * .045, uv.y * 34.0));
  float valley = exp(-pow((uv.y - .34 - .026 * sin(p.x * 5.0)) * 11.4, 2.0));
  sky = mix(sky, parchment, smoothstep(.26,.70,veil) * valley * .48);
  return sky + (hash(floor(p * vec2(610.0, 420.0))) - .5) * .017;
}
void main() {
  vec2 uv = vUv;
  vec2 p = vec2(uv.x * uAspect, uv.y);
  if (uPaintingAspect > 0.) {
    vec2 fit = min(vec2(1.), vec2(uAspect / uPaintingAspect, uPaintingAspect / uAspect));
    vec2 pos = (uv - .5) * fit + .5;
    vec3 view = texture2D(uPainting,pos).rgb;
    float y = dot(view,vec3(.21,.72,.07));
    float mist = cloud(vec2(p.x*5.1-uCloudTime*.072, uv.y*22.));
    float veil = smoothstep(.38,.76,mist) * (1.-smoothstep(.0,.29,abs(uv.y-.48)));
    vec3 day = mix(view,vec3(.94,.964,.93),.14+.20*veil);
    vec3 night = mix(vec3(.032,.054,.108),vec3(.215,.398,.448),y*y);
    night += vec3(.07,.096,.109)*veil;
    night += vec3(.65,.32,.113)*smoothstep(.15,.39,view.r-view.b)*smoothstep(.43,.89,view.r);
    vec2 light = (uv-vec2(.055,.93))*vec2(uAspect,1.);
    night += vec3(.52,.29,.12)*exp(-dot(light,light)*36.);
    gl_FragColor=vec4(srgbToLinear(mix(day,night,uLamp)),1.);
    return;
  }
  if (uCourt > .5) {
    gl_FragColor = vec4(srgbToLinear(cloudCourt(uv, p)), 1.0);
    return;
  }
  vec3 noonSky = mix(vec3(.29, .52, .67), vec3(.71, .83, .86), 1.0 - uv.y);
  vec3 dawnSky = mix(vec3(.20, .18, .35), vec3(.92, .57, .28), 1.0 - uv.y);
  vec3 color = mix(noonSky, dawnSky, uDawn);
  float nearFigure = 1.0 - smoothstep(.12, .45, abs(uv.x - .53));
  float cloudShape = cloud(p * vec2(4.0, 13.0) + vec2(.8, 2.4));
  float strokesNear = cloud(p * vec2(14.0, 38.0) + vec2(2.3, .5));
  float bank = mix(cloudShape, .48 + (strokesNear - .5) * .42, nearFigure * .56);
  float clouds = smoothstep(.40, .68, bank + .06 * sin(uv.y * 22.0 + p.x));
  vec3 cloudShade = mix(vec3(.64, .76, .83), vec3(.40, .29, .48), uDawn);
  vec3 cloudLight = mix(vec3(.92, .96, .96), vec3(1.0, .76, .36), uDawn);
  color = mix(color, mix(cloudShade, cloudLight, smoothstep(.43, .70, bank)),
    clouds * smoothstep(.33, .51, uv.y) * mix(.77, .48, nearFigure));
  vec2 sun = vec2(.79 * uAspect, mix(.80, .55, uDawn));
  float glow = exp(-length((p - sun) * vec2(1.0, 1.4)) * 4.2);
  color += mix(vec3(.056, .082, .09), vec3(.46, .24, .05), uDawn) * glow;
  float horizon = .32 + .015 * sin(p.x * 4.3) + .008 * noise(p * 9.0);
  float ground = 1.0 - smoothstep(horizon - .007, horizon + .007, uv.y);
  float strokes = cloud(vec2(p.x * 38.0 + sin(uv.y * 28.0), uv.y * 19.0));
  vec3 wheat = mix(vec3(.46, .48, .27), vec3(.84, .72, .38), strokes);
  wheat = mix(wheat, vec3(.94, .80, .47), pow(uv.y / max(horizon, .01), 2.0) * .45);
  float cliffs = smoothstep(.35, .62, cloud(p * vec2(7.0, 11.0)));
  vec3 cliff = mix(vec3(.20, .19, .32), vec3(.46, .32, .37), cliffs);
  cliff += vec3(.25, .12, .025) * smoothstep(horizon - .09, horizon, uv.y);
  color = mix(color, mix(wheat, cliff, uDawn), ground);
  float grain = (hash(floor(p * vec2(480.0, 300.0))) - .5) * .027;
  color += grain;
  color *= uTimeTint * mix(1.0, 1.16, uDawn);
  // 调色板使用 sRGB 值，绘画滤镜与颜色 uniform 都使用 Linear-sRGB。
  gl_FragColor = vec4(srgbToLinear(color), 1.0);
}
`;

const paintShader = `
varying vec2 vUv;
uniform sampler2D uImage;
uniform vec2 uTexel;
uniform vec3 uShade;
uniform vec3 uAccent;
void main() {
  float best = 100.0;
  vec3 chosen = vec3(0.0);
  for (int quadrant = 0; quadrant < 4; quadrant++) {
    vec2 direction = vec2(quadrant == 0 || quadrant == 2 ? -1.0 : 1.0,
      quadrant < 2 ? -1.0 : 1.0);
    vec3 sum = vec3(0.0);
    vec3 square = vec3(0.0);
    for (int y = 0; y < 3; y++) {
      for (int x = 0; x < 3; x++) {
        vec2 offset = vec2(float(x), float(y)) * direction * uTexel * 1.6;
        vec3 sampleColor = texture2D(uImage, vUv + offset).rgb;
        sum += sampleColor;
        square += sampleColor * sampleColor;
      }
    }
    vec3 mean = sum / 9.0;
    vec3 variance = abs(square / 9.0 - mean * mean);
    float score = dot(variance, vec3(1.0));
    if (score < best) {
      best = score;
      chosen = mean;
    }
  }
  float luminance = dot(chosen, vec3(.2126, .7152, .0722));
  chosen = mix(chosen, uShade, (1.0 - smoothstep(.15, .45, luminance)) * .12);
  chosen = mix(chosen, uAccent, smoothstep(.65, .95, luminance) * .08);
  gl_FragColor = vec4(chosen, 1.0);
}
`;

const compositeShader = `
varying vec2 vUv;
uniform sampler2D uImage;
void main() {
  gl_FragColor = texture2D(uImage, vUv);
  #include <colorspace_fragment>
}
`;

export class Landscape {
  private source = new THREE.Scene();
  private filtered = new THREE.Scene();
  private output = new THREE.Scene();
  private camera = new THREE.Camera();
  private geometry = new THREE.PlaneGeometry(2, 2);
  private target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  private painted = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  private sky = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: landscapeShader,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uDawn: { value: 0 },
      uCourt: { value: 0 },
      uLamp: { value: 0 },
      uPainting: { value: null },
      uPaintingAspect: { value: 0 },
      uCloudTime: { value: 0 },
      uTimeTint: { value: new THREE.Vector3(1, 1, 1) },
      uAspect: { value: 1 },
    },
  });
  private paint = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: paintShader,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uImage: { value: this.target.texture },
      uTexel: { value: new THREE.Vector2(1, 1) },
      uShade: { value: new THREE.Color('#697f8d') },
      uAccent: { value: new THREE.Color('#e7c87c') },
    },
  });
  private composite = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: compositeShader,
    toneMapped: false,
    depthTest: false,
    depthWrite: false,
    uniforms: { uImage: { value: this.painted.texture } },
  });
  private revision = 0;
  private paintedRevision = -1;
  private hour = -1;

  constructor() {
    this.source.add(new THREE.Mesh(this.geometry, this.sky));
    this.filtered.add(new THREE.Mesh(this.geometry, this.paint));
    this.output.add(new THREE.Mesh(this.geometry, this.composite));
  }

  private image?: ImageBitmap;
  async loadBackdrop(model: string, filename: string, signal: AbortSignal) {
    if (!/^[a-zA-Z0-9_-]+\.webp$/.test(filename)) throw new Error('无效的主题画文件名');
    const response = await fetch(new URL('../../theme/' + filename, new URL(model, self.location.href)), { signal });
    if (!response.ok) throw new Error('主题画载入失败 ' + response.status);
    const image = await createImageBitmap(await response.blob(), { imageOrientation: 'flipY', colorSpaceConversion: 'none' });
    this.image = image;
    const texture = new THREE.Texture(image);
    texture.needsUpdate = true;
    this.sky.uniforms.uPainting!.value = texture;
    this.sky.uniforms.uPaintingAspect!.value = image.width / image.height;
    this.revision++;
  }

  setTimeline(timeline: string, themeId?: string) {
    const dawn = timeline === 'v36_khaslana';
    const court = themeId?.startsWith('floating_chessboard_');
    this.sky.uniforms.uDawn!.value = dawn ? 1 : 0;
    this.sky.uniforms.uCourt!.value = court ? 1 : 0;
    this.sky.uniforms.uLamp!.value = themeId === 'floating_chessboard_night' || themeId === 'secret_base_night' ? 1 : 0;
    this.paint.uniforms.uShade!.value.set(dawn ? '#55436e' : court ? '#3e6370' : '#697f8d');
    this.paint.uniforms.uAccent!.value.set(dawn ? '#edb45d' : court ? '#d7cbaa' : '#e7c87c');
    this.revision++;
  }

  resize(width: number, height: number) {
    const scale = Math.min(1, 960 / width, 720 / height);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    this.target.setSize(w, h);
    this.painted.setSize(w, h);
    this.sky.uniforms.uAspect!.value = width / height;
    this.paint.uniforms.uTexel!.value.set(1 / w, 1 / h);
    this.revision++;
  }

  private updateTint() {
    const hour = new Date().getHours();
    if (hour !== this.hour) {
      this.hour = hour;
      const tint = this.sky.uniforms.uTimeTint!.value as THREE.Vector3;
      if (hour < 5 || hour >= 21) tint.setScalar(.86);
      else if (hour < 9) tint.set(1, 1, 1.04);
      else if (hour < 14) tint.set(1, 1, 1);
      else if (hour < 17) tint.set(1.03, 1.01, .96);
      else tint.set(1.07, 1, .89).multiplyScalar(.92);
      this.revision++;
    }
  }

  private pass(renderer: THREE.WebGLRenderer, scene: THREE.Scene, target: THREE.WebGLRenderTarget, compile = false) {
    renderer.setRenderTarget(target);
    try {
      if (compile) renderer.compile(scene, this.camera);
      else {
        renderer.clear();
        renderer.render(scene, this.camera);
      }
    } finally { renderer.setRenderTarget(null); }
  }

  *prepare(renderer: THREE.WebGLRenderer): Generator<GpuJob> {
    yield ['compile-landscape-source', () => this.pass(renderer, this.source, this.target, true)];
    yield ['compile-landscape-paint', () => this.pass(renderer, this.filtered, this.painted, true)];
    yield ['compile-landscape-output', () => renderer.compile(this.output, this.camera)];
    this.updateTint();
    const revision = this.revision;
    yield ['landscape-source', () => this.pass(renderer, this.source, this.target)];
    yield ['landscape-paint', () => {
      this.pass(renderer, this.filtered, this.painted);
      this.paintedRevision = revision;
    }];
  }

  render(renderer: THREE.WebGLRenderer, now: number, reducedMotion: boolean) {
    this.updateTint();
    const cloudTime = this.sky.uniforms.uCloudTime!;
    if (this.sky.uniforms.uCourt!.value && !reducedMotion) {
      const next = Math.floor(now / 125) / 8;
      if (next !== cloudTime.value) {
        cloudTime.value = next;
        this.revision++;
      }
    }
    if (this.revision !== this.paintedRevision) {
      this.pass(renderer, this.source, this.target);
      this.pass(renderer, this.filtered, this.painted);
      this.paintedRevision = this.revision;
    }
    renderer.render(this.output, this.camera);
  }

  dispose() {
    this.sky.uniforms.uPainting!.value?.dispose();
    this.image?.close();
    this.target.dispose();
    this.painted.dispose();
    this.composite.dispose();
    this.geometry.dispose();
    this.sky.dispose();
    this.paint.dispose();
  }
}
