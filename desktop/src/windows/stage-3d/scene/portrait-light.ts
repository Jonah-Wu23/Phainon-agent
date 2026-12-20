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

// StellarToon 的明暗图按 UV 标注高光、遮蔽和材质编号。色阶表每两行代表一种材质。
const stellarLight = `
  vec4 mask = texture2D(uLightMap,vMapUv);
  vec3 sun = normalize(mix(vec3(-.08,.28,1.),vec3(-.52,.24,.86),lamp));
  float facing = dot(normal,sun);
  float halfLambert = facing*.5 + mask.g - .5;
  float diffuseBand = smoothstep(-.025,.025,halfLambert);
  float row = 1. - (floor(mask.a*8. + .02)+.5)/8.;
  vec2 rampUV = vec2(clamp(halfLambert+.51,.01,.99),mix(row,.5,isHair));
  vec3 ramp = mix(texture2D(uWarm,rampUV).rgb, texture2D(uCool,rampUV).rgb,lamp);
  vec3 dye = mix(ramp,vec3(1.),diffuseBand);
`;
const stellarHair = stellarLight + `
  float crown = smoothstep(-.98,.50,rest.y);
  vec3 under = mix(vec3(.99,.94,1.),vec3(.75,.82,.97),lamp);
  vec3 silver = mix(vec3(1.19,1.18,1.16),vec3(1.09,1.08,1.08),smoothstep(.55,1.65,rest.y));
  outgoingLight = base*dye*mix(under,silver,crown);
  float gloss = smoothstep(.4,.65,mask.b)*smoothstep(-.12,.3,facing);
  outgoingLight += vec3(1.,.977,.835)*.30*gloss;
  outgoingLight += vec3(.877,.832,.838)*smoothstep(.65,.95,edge)*.085;
`;
const stellarCloth = stellarLight + `
  float gloss = dot(normal,normalize(V+sun));
  float spec = smoothstep(.88,.97,gloss)*mask.b;
  float gold = smoothstep(.02,.15,base.r-base.b);
  vec3 foil = mix(vec3(.96,.95,1.),vec3(1.,.84,.53),gold);
  outgoingLight = base*dye*mix(.99,1.11,diffuseBand);
  outgoingLight += foil*spec*(.035+.12*metal)*smoothstep(.04,.30,base.r);
  outgoingLight += edgeColor*rim*.045;
`;
const stellarFace = `
  vec3 faceKey = normalize(vec3(-.14-.42*lamp,0.,1.));
  float side = dot(uRight,faceKey);
  float angle = acos(clamp(dot(uHead,faceKey),-1.,1.))/3.141593;
  vec2 sdf = vec2(texture2D(uFaceMap,vMapUv).a,texture2D(uFaceMap,vec2(1.-vMapUv.x,vMapUv.y)).a);
  // 越过主光方向时交叉淡化两侧阴影，避免鼻翼和眼下的暗面突然跳边。
  float blend = smoothstep(-.10,.10,side);
  vec2 shades = 1.-smoothstep(angle-.02,angle+.02,sdf);
  float shade = mix(shades.x,shades.y,blend);
  // 鼻翼跟随模型鼻尖和鼻底，转头时保留迎光侧的亮面，避免反向的 SDF 在鼻侧形成白斑。
  vec2 nose = vec2(rest.x,rest.y+.346);
  vec2 wings = 1.-smoothstep(.03,.16,sdf);
  float wing = (1.-smoothstep(.105,.19,length(nose))) * mix(wings.x,wings.y,blend);
  float shadow = mix(smoothstep(.12,.46,angle),shade,smoothstep(.14,.34,length(nose)))*.28;
  vec3 skin = base * vec3(1.155,1.122,1.113);
  outgoingLight = skin * mix(vec3(1.),vec3(.955,.875,.86),shadow);
  outgoingLight *= mix(vec3(1.),vec3(.997,.814,.76),wing);
`;

// Goo 的 Set Depth 把眼部深度前移 0.1 个 Blender 单位。只改变深度检测，保持蒙皮后的屏幕坐标。
const seeThrough = `
  vec2 eyeMask = texture2D(uFaceMap,vMapUv).rg;
  float forward = smoothstep(.12,.96,uHead.z);
  diffuseColor.a *= .30 * eyeMask.g * (1.-max(eyeMask.r-eyeMask.g,0.)) * forward;
  if (diffuseColor.a < .002) discard;
  float depth = max(vViewPosition.z - 1.25,.01);
  gl_FragDepth = .5 * (1. - projectionMatrix[2][2] + projectionMatrix[3][2] / depth);
`;

export function portraitShader(material: MeshToonMaterial, surface: Surface, portrait: Portrait,
  lamp: boolean, overlay = false) {
  const { rig, direction, right, map } = portrait;
  const layers = surface === 'hair' ? portrait.hair :
    surface === 'cloth' || surface === 'metal' ? portrait.body : undefined;
  material.customProgramCacheKey = () => ['portrait',!!rig.stellar,surface,lamp,overlay].join(':');
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { uHead: { value: direction }, uRight: { value: right },
      uFaceMap: { value: map }, uEyeY: { value: rig.eyesY }, uRadius: { value: rig.headRadius } });
    shader.vertexShader = 'varying vec3 rest; uniform float uEyeY,uRadius;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nrest=(position-vec3(0.,uEyeY,0.))/uRadius;');
    if (layers) Object.assign(shader.uniforms, {
      uLightMap: { value: layers[0] }, uWarm: { value: layers[1] }, uCool: { value: layers[2] },
    });
    const pigment = rig.stellar ? (
      surface === 'hair' ? stellarHair : layers ? stellarCloth : surface === 'face' ? stellarFace :
      surface === 'skin' ? 'outgoingLight=base*mix(vec3(1.13),vec3(1.01,.88,.87),smoothstep(-1.6,-1.15,rest.y));' :
      surface === 'brow' ? 'outgoingLight=base*.86+vec3(.062,.055,.055);' : 'outgoingLight=base*1.14;'
    ) : surface === 'face' ? face : surface === 'hair' ? hair :
      surface === 'metal' || surface === 'cloth' ? outfit :
      surface === 'skin' ? 'outgoingLight=base*mix(vec3(.98,.76,.69),vec3(1.15,1.09,1.02),band);' :
      surface === 'iris' ? 'outgoingLight=base*vec3(1.21,1.13,.98)+vec3(.036,.014,.0);' :
      'outgoingLight=base*mix(vec3(1.),vec3(1.,.965,.94),lamp);';
    const code = `
      const float lamp=${lamp ? '1.' : '0.'};
      const float metal=${surface === 'metal' ? '1.' : '0.'};
      const float isHair=${surface === 'hair' ? '1.' : '0.'};
      vec3 V=normalize(vViewPosition);
      vec3 key=normalize(mix(vec3(-.49,.49,.83),vec3(-.81,.28,.58),lamp));
      vec3 base=diffuseColor.rgb;
      float nl=dot(normal,key);
      float band=smoothstep(-.08,.075,nl);
      float edge=1.-clamp(dot(normal,V),0.,1.);
      float rim=smoothstep(.25,.81,edge)*smoothstep(-.18,.56,dot(normal,vec3(.9,.36,-.3)));
      vec3 edgeColor=mix(vec3(.86,.91,.97),vec3(.43,.69,.84),lamp);
      ${pigment}
      ${rig.stellar ? 'outgoingLight*=mix(vec3(1.),vec3(.86,.90,1.),lamp);' : ''}
      ${overlay ? rig.stellar ? seeThrough : 'diffuseColor.a *= smoothstep(.64,.94,uHead.z)*.46;' : ''}
    `;
    shader.fragmentShader = (overlay && rig.stellar ? 'uniform mat4 projectionMatrix;\n' : '') +
      'varying vec3 rest; uniform vec3 uHead,uRight; uniform sampler2D uFaceMap,uLightMap,uWarm,uCool;\n' +
      shader.fragmentShader.replace('#include <opaque_fragment>',code+'\n#include <opaque_fragment>');
  };
}
