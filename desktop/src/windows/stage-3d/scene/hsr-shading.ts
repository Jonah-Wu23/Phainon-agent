import type { MeshToonMaterial } from 'three';

// 画架信笺沿用原有时间线的曝光与色彩转换。
export function applyStellarSurface(material: MeshToonMaterial, name: string, timeline: string, themeId?: string, eco = false) {
  const face = /^(颜|顔|脸|口|舌|齿|白目|目|目光|眉|眉睫|睫|眼白|眼睛|眉毛|牙齿|舌头|口腔)[+＋\d]*$/.test(name);
  const hair = /髪|头发|頭髮|hair/i.test(name);
  const metal = /金属|肩甲|挂饰|腰饰|晶体|腰甲|手甲|饰铁/.test(name);
  const dawn = timeline === 'v36_khaslana';
  const court = themeId?.startsWith('floating_chessboard_');
  const lamp = court && themeId === 'floating_chessboard_night' && !eco;
  const surface = face ? 'face' : hair ? 'hair' : metal ? 'metal' : 'cloth';
  material.customProgramCacheKey = () => ['stellar', surface, timeline, themeId, eco].join(':');
  material.onBeforeCompile = shader => {
    // PMX 只有颜色贴图。沿用原始透明度，以视空间法线近似工程的分区阴影。
    const shading = `
      vec3 lightDir = normalize(${lamp ? 'vec3(-.88,.26,.53)' : court && !eco ? 'vec3(-.31,.82,.66)' : 'vec3(-.42,.58,.76)'});
      vec3 viewDir = normalize(vViewPosition);
      float band = smoothstep(-0.03, 0.035, dot(normal, lightDir));
      float edge = pow(1.0 - max(dot(normal, viewDir), 0.0), 4.0);
      float gloss = pow(max(dot(normal, normalize(lightDir + viewDir)), 0.0), 10.0);
      vec3 shadow = ${lamp ? (face ? 'vec3(.73,.72,.70)' : 'vec3(.37,.49,.53)') :
        face ? 'vec3(.99,.916,.878)' : dawn ? 'vec3(.52,.48,.62)' : court ? 'vec3(.66,.72,.71)' : 'vec3(.62,.63,.74)'};
      vec3 lightTint = ${lamp ? 'vec3(1.06,.91,.73)' : court ? 'vec3(1.02,.99,.95)' : 'vec3(1.0)'};
      vec3 painted = diffuseColor.rgb * mix(shadow, lightTint, band);
      outgoingLight = painted + totalEmissiveRadiance * .2;
      vec3 backDir = normalize(vec3(.84, .38, -.39));
      float backEdge = smoothstep(.15, .80, dot(normal, backDir)) * pow(edge, .75);
      vec3 rim = ${dawn ? 'vec3(.94,.40,.085)' : court ? 'vec3(.28,.62,.53)' : 'vec3(.17,.42,.62)'};
      outgoingLight += rim * backEdge * ${face ? ".16" : dawn ? ".62" : ".34"};
      ${hair ? 'outgoingLight += diffuseColor.rgb * (.217 * smoothstep(.76,.84,gloss) + .30 * edge);' : ''}
      ${metal ? 'outgoingLight += vec3(.32,.27,.20) * smoothstep(.80,.85,gloss) + diffuseColor.rgb * .22 * edge;' : ''}
    `;
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', shading + '\n#include <opaque_fragment>')
      .replace('#include <tonemapping_fragment>', dawn ? 'gl_FragColor.rgb = AgXToneMapping(gl_FragColor.rgb * 1.45 / toneMappingExposure);' : '');
  };
}
