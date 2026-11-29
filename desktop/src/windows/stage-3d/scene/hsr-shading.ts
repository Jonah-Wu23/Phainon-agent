import type { MeshToonMaterial } from 'three';

// 两份修复版工程分别使用 Standard 与 AgX；画布背景保留自己的曝光。
export function applyStellarSurface(material: MeshToonMaterial, name: string, timeline: string) {
  const face = /^(颜|顔|脸|口|舌|齿|白目|目|目光|眉|眉睫|睫)[+＋]?$/.test(name);
  const hair = /髪|头发|頭髮|hair/i.test(name);
  const metal = /金属|肩甲|挂饰|腰饰|晶体/.test(name);
  const dawn = timeline === 'v36_khaslana';
  const surface = face ? 'face' : hair ? 'hair' : metal ? 'metal' : 'cloth';
  material.customProgramCacheKey = () => 'stellar:' + surface + ':' + timeline;
  material.onBeforeCompile = shader => {
    // PMX 只有颜色贴图。沿用原始透明度，以视空间法线近似工程的分区阴影。
    const shading = `
      vec3 lightDir = normalize(vec3(-0.42, 0.58, 0.76));
      vec3 viewDir = normalize(vViewPosition);
      float band = smoothstep(-0.03, 0.035, dot(normal, lightDir));
      float edge = pow(1.0 - max(dot(normal, viewDir), 0.0), 4.0);
      float gloss = pow(max(dot(normal, normalize(lightDir + viewDir)), 0.0), 10.0);
      vec3 shadow = ${face ? 'vec3(.99,.916,.878)' : dawn ? 'vec3(.52,.48,.62)' : 'vec3(.62,.63,.74)'};
      vec3 painted = diffuseColor.rgb * mix(shadow, vec3(1.0), band);
      outgoingLight = painted + totalEmissiveRadiance * .2;
      vec3 backDir = normalize(vec3(.84, .38, -.39));
      float backEdge = smoothstep(.15, .80, dot(normal, backDir)) * pow(edge, .75);
      vec3 rim = ${dawn ? "vec3(.94,.40,.085)" : "vec3(.17,.42,.62)"};
      outgoingLight += rim * backEdge * ${face ? ".16" : dawn ? ".62" : ".34"};
      ${hair ? 'outgoingLight += diffuseColor.rgb * (.217 * smoothstep(.76,.84,gloss) + .30 * edge);' : ''}
      ${metal ? 'outgoingLight += vec3(.32,.27,.20) * smoothstep(.80,.85,gloss) + diffuseColor.rgb * .22 * edge;' : ''}
    `;
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', shading + '\n#include <opaque_fragment>')
      .replace('#include <tonemapping_fragment>', dawn ? 'gl_FragColor.rgb = AgXToneMapping(gl_FragColor.rgb * 1.45 / toneMappingExposure);' : '');
  };
}
