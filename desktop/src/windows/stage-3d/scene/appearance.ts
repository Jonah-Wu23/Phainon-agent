import * as THREE from 'three';

import { applyStellarSurface } from './hsr-shading';
import { paintPortrait, type Portrait } from './portrait';

export function createAppearance(mesh: THREE.SkinnedMesh, timeline: string, themeId?: string, eco = false, portrait?: Portrait) {
  const original = mesh.material;
  const ramp = new THREE.DataTexture(new Uint8Array([65, 65, 65, 255, 150, 150, 150, 255, 244, 244, 244, 255]), 3, 1, THREE.RGBAFormat);
  ramp.minFilter = THREE.NearestFilter;
  ramp.magFilter = THREE.NearestFilter;
  ramp.generateMipmaps = false;
  ramp.needsUpdate = true;
  const materials = (Array.isArray(original) ? original : [original]).map(source => {
    const material = source as THREE.MeshToonMaterial;
    let toon: THREE.MeshToonMaterial;
    if (material.isMeshToonMaterial) {
      toon = material.clone();
    } else {
      const surface = source as THREE.MeshPhongMaterial;
      toon = new THREE.MeshToonMaterial({
        color: surface.color,
        map: surface.map,
        alphaMap: surface.alphaMap,
        emissive: surface.emissive,
        emissiveMap: surface.emissiveMap,
        emissiveIntensity: surface.emissiveIntensity,
        normalMap: surface.normalMap,
        normalScale: surface.normalScale,
        bumpMap: surface.bumpMap,
        bumpScale: surface.bumpScale,
        opacity: source.opacity,
        transparent: source.transparent,
        alphaTest: source.alphaTest,
        side: source.side,
        depthWrite: source.depthWrite,
        blending: source.blending,
      });
      toon.userData = { ...source.userData };
    }
    // MMD 加载器用 emissive 代替原材质的环境色；保留少量底色，避免盖过光影。
    toon.emissiveIntensity *= .25;
    toon.name = source.name;
    toon.gradientMap ??= ramp;
    toon.userData.outlineParameters ??= {
      thickness: .0022,
      color: [.16, .17, .23],
      alpha: Math.min(1, toon.opacity),
      visible: toon.opacity > .01,
    };
    if (!portrait) applyStellarSurface(toon, source.name, timeline, themeId, eco);
    return toon;
  });
  const detach = portrait && paintPortrait(mesh, materials, portrait, themeId, eco);
  mesh.material = Array.isArray(original) ? materials : materials[0]!;
  return () => {
    detach?.();
    mesh.material = original;
    for (const material of materials) material.dispose();
    ramp.dispose();
  };
}

export class StageLighting {
  private ambient = new THREE.HemisphereLight();
  private key = new THREE.DirectionalLight();
  private fill = new THREE.DirectionalLight('#b6daf6');
  private rim = new THREE.DirectionalLight('#70bcff', 0);
  private shadowMaterial = new THREE.ShaderMaterial({
    userData: { outlineParameters: { visible: false } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uColor: { value: new THREE.Color('#697f8d') }, uOpacity: { value: .25 } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      uniform vec3 uColor;
      uniform float uOpacity;
      void main() {
        float radius = length((vUv - .5) * 2.0);
        float opacity = (1.0 - smoothstep(.05, 1.0, radius)) * uOpacity;
        gl_FragColor = vec4(uColor, opacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  private shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.shadowMaterial);

  constructor(scene: THREE.Scene, box: THREE.Box3, foot: THREE.Vector3, height: number, private readonly transparent = false) {
    const center = box.getCenter(new THREE.Vector3());
    this.key.position.set(center.x + height, center.y + height * .95, center.z + height * .9);
    this.fill.position.set(center.x - height, center.y + height * .6, center.z + height);
    this.rim.position.set(center.x - height, center.y + height, center.z - height);
    for (const light of [this.key, this.fill, this.rim]) {
      light.target.position.copy(center);
      scene.add(light, light.target);
    }
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.copy(foot);
    this.shadow.position.y += height * .003;
    this.shadow.position.z += height * (this.transparent ? .07 : .15);
    this.shadow.scale.set(height * .44, height * (this.transparent ? .34 : .57), 1);
    this.shadow.renderOrder = -1;
    scene.add(this.ambient, this.shadow);
  }

  setTimeline(timeline: string, eco = false, themeId?: string) {
    const dawn = timeline === 'v36_khaslana';
    const court = themeId?.startsWith('floating_chessboard_');
    const lamplight = court && themeId === 'floating_chessboard_night';
    this.ambient.color.set(dawn ? '#b8c9ec' : '#c5e2ed');
    this.ambient.groundColor.set(dawn ? '#65536f' : '#93835f');
    this.ambient.intensity = dawn ? .72 : .95;
    this.key.color.set(dawn ? '#ffbc65' : '#fff0cd');
    this.key.intensity = dawn ? 2.45 : 1.8;
    const center = this.key.target.position;
    const distance = this.key.position.x - center.x;
    this.key.position.z = center.z + distance * (dawn ? -1.2 : .9);
    this.fill.intensity = dawn ? .48 : .28;
    this.rim.intensity = dawn ? 1.15 : .2;
    this.ambient.visible = this.fill.visible = this.rim.visible = this.shadow.visible = !eco;
    if (eco) {
      this.key.position.z = center.z + distance;
      this.key.color.set('#fff2da');
      this.key.intensity = 2.1;
    }
    this.shadowMaterial.uniforms.uColor!.value.set(this.transparent
      ? (dawn ? '#edb45d' : '#697f8d') : (dawn ? '#35263c' : court ? '#334a43' : '#566175'));
    this.shadowMaterial.uniforms.uOpacity!.value = this.transparent ? .24 : (dawn ? .67 : .55);
    if (court && !eco) {
      this.ambient.color.set(lamplight ? '#8faeaf' : '#f4efdc');
      this.ambient.groundColor.set('#56776c');
      this.key.color.set(lamplight ? '#ffc582' : '#fff2dc');
      this.key.position.set(center.x - distance, center.y + distance * (lamplight ? .32 : 1.3), center.z + distance);
      this.fill.intensity = lamplight ? .16 : .35;
    }
  }

  dispose() {
    this.shadow.geometry.dispose();
    this.shadowMaterial.dispose();
    this.ambient.dispose();
    this.key.dispose();
    this.fill.dispose();
    this.rim.dispose();
  }
}
