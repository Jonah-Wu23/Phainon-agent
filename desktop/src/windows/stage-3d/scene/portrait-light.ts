import type { MeshToonMaterial } from 'three';
import type { Portrait, Surface } from './portrait';

// 色彩计算全在线性空间完成。面部只用头骨方向和 FaceMap，保留眼睛原画的色阶。
const face = `
  vec3 headLight = normalize(vec3(key.x, 0., key.z));
  float side = dot(uRight, headLight);
  float forward = dot(uHead, headLight);
  vec2 cheek = vec2(side < 0. ? vMapUv.x : 1.-vMapUv.x, vMapUv.y);
  float sdf = texture2D(uFaceMap,cheek).a;
  float border = acos(clamp(forward,-1.,1.)) / 3.141593;
  float aa = max(fwidth(sdf)*1.4,.008);
  float light = smoothstep(border-aa,border+aa,sdf);
  vec2 cheekPoint = (vec2(abs(rest.x),rest.y)-vec2(.48,-.19))*vec2(4.,8.);
  float blush = exp(-dot(cheekPoint,cheekPoint));
  vec3 ink = mix(vec3(.985,.858,.843),vec3(1.),light);
  ink *= mix(vec3(1.),vec3(1.,.884,.88),.52*blush);
  ink *= mix(vec3(1.),vec3(.96,.81,.765),smoothstep(.04,.43,rest.y)*.67);
  outgoingLight = base * ink * mix(vec3(1.20,1.22,1.19),vec3(1.14,1.025,.979),lamp);
`;

const hair = `
  float keySide = dot(normal, normalize(mix(vec3(-.61,.63,.48),key,lamp)));
  float softEdge = max(fwidth(keySide)*.65,.024);
  float form = smoothstep(.06-softEdge,.06+softEdge,keySide);
  float direct = smoothstep(.48-softEdge,.48+softEdge,keySide);
  vec3 shade = mix(vec3(.43,.46,.59),vec3(.30,.38,.53),lamp);
  vec3 midtone = mix(vec3(.70,.72,.82),vec3(.62,.60,.64),lamp);
  vec3 silver = mix(vec3(.99,.98,1.02),vec3(1.03,.94,.85),lamp);
  vec3 dye = mix(mix(shade,midtone,form),silver,direct);
  float crown = smoothstep(-.38,1.22,rest.y);
  float sweep = rest.y + .28*rest.x*rest.x + .1*rest.x + .15*normal.x;
  float streak = 1.-smoothstep(.028,.074,abs(sweep-.9));
  float strand = smoothstep(.11,.67,normal.y + .4*normal.x);
  float fold = smoothstep(.27,.79,edge) * (1.-.65*direct);
  outgoingLight = base * dye * (.91+.09*crown) * (1.-.25*fold);
  outgoingLight += base * streak * strand * direct * .17;
  outgoingLight += edgeColor * rim * .18;
`;

const outfit = `
  float gold = smoothstep(.045,.20,base.r-base.b)*smoothstep(.10,.38,base.g);
  float steel = max(gold,metal);
  vec3 dark = mix(vec3(.45,.45,.61),vec3(.29,.36,.55),lamp);
  vec3 bright = mix(vec3(1.29,1.23,1.18),vec3(1.29,.97,.78),lamp);
  float value = .22+.56*band+.22*max(nl,0.);
  outgoingLight = base*mix(dark,bright,value);
  vec3 reflection = reflect(-V,normal);
  float hot = pow(max(0.,dot(normal,normalize(V+key))),32.);
  float strip = 1.-smoothstep(.055,.16,abs(reflection.y+.2*reflection.x-.27));
  vec3 foil = mix(vec3(.58,.63,.69),vec3(1.,.68,.24),max(gold,lamp*.45));
  outgoingLight += foil * steel * (.35*strip + .39*hot + .23*smoothstep(.66,.71,hot));
  outgoingLight += gold * vec3(.18,.103,.028) * (band+.4);
  outgoingLight += edgeColor * rim * (.23+.67*steel);
`;

export function portraitShader(material: MeshToonMaterial, surface: Surface, portrait: Portrait,
  lamp: boolean, overlay = false) {
  const { rig, direction, right, map } = portrait;
  material.customProgramCacheKey = () => ['portrait',surface,lamp,overlay].join(':');
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { uHead: { value: direction }, uRight: { value: right },
      uFaceMap: { value: map }, uEyeY: { value: rig.eyesY }, uRadius: { value: rig.headRadius } });
    shader.vertexShader = 'varying vec3 rest; uniform float uEyeY,uRadius;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nrest=(position-vec3(0.,uEyeY,0.))/uRadius;');
    const pigment = surface === 'face' ? face : surface === 'hair' ? hair :
      surface === 'metal' || surface === 'cloth' ? outfit :
      surface === 'skin' ? 'outgoingLight=base*mix(vec3(.98,.76,.69),vec3(1.15,1.09,1.02),band);' :
      surface === 'iris' ? 'outgoingLight=base*vec3(1.21,1.13,.98)+vec3(.036,.014,.0);' :
      'outgoingLight=base*mix(vec3(1.),vec3(1.,.965,.94),lamp);';
    const code = `
      const float lamp=${lamp ? '1.' : '0.'};
      const float metal=${surface === 'metal' ? '1.' : '0.'};
      vec3 V=normalize(vViewPosition);
      vec3 key=normalize(mix(vec3(-.49,.49,.83),vec3(-.81,.28,.58),lamp));
      vec3 base=diffuseColor.rgb;
      float nl=dot(normal,key);
      float band=smoothstep(-.08,.075,nl);
      float edge=1.-clamp(dot(normal,V),0.,1.);
      float rim=smoothstep(.25,.81,edge)*smoothstep(-.18,.56,dot(normal,vec3(.9,.36,-.3)));
      vec3 edgeColor=mix(vec3(.86,.91,.97),vec3(.43,.69,.84),lamp);
      ${pigment}
      ${overlay ? 'diffuseColor.a *= smoothstep(.64,.94,uHead.z)*.46;' : ''}
    `;
    shader.fragmentShader = 'varying vec3 rest; uniform vec3 uHead,uRight; uniform sampler2D uFaceMap;\n' +
      shader.fragmentShader.replace('#include <opaque_fragment>',code+'\n#include <opaque_fragment>');
  };
}
