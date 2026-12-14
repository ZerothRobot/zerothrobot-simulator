// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    把外观规则编译进 MeshStandardMaterial 的着色器：颜色在**片元**里按解析规则求值，
 *    不往几何上烘顶点色。于是颜色边界是解析曲线——跟网格疏密无关，屏幕上没有锯齿，
 *    换皮肤也不用重建几何。
 *
 * 与导出端的关系：
 *    导出（3MF/STL）用同一条边界去**切几何**（roborigo-appearance/tools/appearance_cut.py），
 *    模型上的分界是这条曲线的折线逼近（误差 < 0.1 mm，远小于 0.4 mm 喷头）。
 *    规则参数同源，公式逐条对应（见 appearance-paint.js 的 colorAt）。
 *
 * 容量：
 *    着色器里的循环上限是编译期常量，按零件实际规则数取 2/4/8/16 档，
 *    并把档位编进 `customProgramCacheKey`，避免不同容量的材质共用同一份程序。
 */

import * as THREE from "three";

const RULE_TEXTURE_CACHE = new Map();

function ruleTexture(src) {
  if (!RULE_TEXTURE_CACHE.has(src)) {
    const texture = new THREE.TextureLoader().load(src);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    RULE_TEXTURE_CACHE.set(src, texture);
  }
  return RULE_TEXTURE_CACHE.get(src);
}

const RULE_CAP_STEPS = [2, 4, 8, 16];

function capFor(count) {
  return RULE_CAP_STEPS.find((step) => step >= count) ?? RULE_CAP_STEPS[RULE_CAP_STEPS.length - 1];
}

const VERTEX_DECLARATION = "varying vec3 vRuleLocal;\n";
const VERTEX_BODY = "#include <begin_vertex>\nvRuleLocal = position;\n";

function fragmentDeclaration(caps) {
  return `
#define RULE_BLOCKS ${caps.blocks}
#define RULE_REGIONS ${caps.regions}
#define RULE_DECALS ${caps.decals}
#define RULE_TEXTURES ${caps.textures}

varying vec3 vRuleLocal;

uniform vec3 uRuleLow;
uniform vec3 uRuleSpan;
uniform vec3 uRuleBase;
// x=local roughness, y=local metalness, z=local PBR enabled.
uniform vec3 uRuleFinish;

uniform int uBlockCount;
uniform int uBlockAxis[RULE_BLOCKS];
uniform vec2 uBlockRange[RULE_BLOCKS];
uniform vec3 uBlockColor[RULE_BLOCKS];

uniform int uRegionCount;
uniform int uRegionKind[RULE_REGIONS];
uniform int uRegionAxis[RULE_REGIONS];
uniform vec3 uRegionCenter[RULE_REGIONS];
uniform vec3 uRegionHalf[RULE_REGIONS];
uniform vec2 uRegionRadial[RULE_REGIONS];
uniform vec3 uRegionColor[RULE_REGIONS];

uniform int uDecalCount;
uniform int uDecalShape[RULE_DECALS];
uniform int uDecalAxis[RULE_DECALS];
uniform int uDecalU[RULE_DECALS];
uniform int uDecalV[RULE_DECALS];
uniform vec2 uDecalCenter[RULE_DECALS];
uniform vec2 uDecalRadius[RULE_DECALS];
uniform vec3 uDecalFace[RULE_DECALS];
uniform vec3 uDecalColor[RULE_DECALS];

uniform int uTextureCount;
uniform sampler2D uTextureMap;
uniform int uTextureAxis[RULE_TEXTURES];
uniform int uTextureU[RULE_TEXTURES];
uniform int uTextureV[RULE_TEXTURES];
uniform vec2 uTextureFace[RULE_TEXTURES];
uniform vec4 uTextureRect[RULE_TEXTURES];

float ruleAxis(vec3 value, int axis) {
  return axis == 0 ? value.x : axis == 1 ? value.y : value.z;
}
`;
}

// 与 PartPaint.colorAt 的判定顺序完全一致：图案 > 区域 > 色带 > 底色。
const FRAGMENT_BODY = `
  vec3 ruleColor = uRuleBase;
  vec3 ruleNormalized = (vRuleLocal - uRuleLow) / uRuleSpan - 0.5;
  bool ruleHit = false;

  // Blend the image into the chest diffuse without adding geometry.
  for (int i = 0; i < RULE_TEXTURES; i++) {
    if (!ruleHit && i < uTextureCount) {
      vec2 face = uTextureFace[i];
      if (abs(ruleAxis(vRuleLocal, uTextureAxis[i]) - face.x) <= face.y) {
        vec4 rect = uTextureRect[i];
        vec2 uv = vec2(
          (ruleAxis(vRuleLocal, uTextureU[i]) - rect.x) / rect.z + 0.5,
          (ruleAxis(vRuleLocal, uTextureV[i]) - rect.y) / rect.w + 0.5
        );
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
          vec4 mark = texture2D(uTextureMap, uv);
          if (mark.a > 0.001) {
            ruleColor = mix(ruleColor, mark.rgb, mark.a);
            ruleHit = true;
          }
        }
      }
    }
  }

  for (int i = 0; i < RULE_DECALS; i++) {
    if (!ruleHit && i < uDecalCount) {
      vec3 face = uDecalFace[i];
      if (abs(ruleAxis(vRuleLocal, uDecalAxis[i]) - face.x) <= face.y) {
        float du = (ruleAxis(ruleNormalized, uDecalU[i]) - uDecalCenter[i].x) / max(1e-6, uDecalRadius[i].x);
        float dv = (ruleAxis(ruleNormalized, uDecalV[i]) - uDecalCenter[i].y) / max(1e-6, uDecalRadius[i].y);
        int shape = uDecalShape[i];
        if (shape == 2) {
          if (abs(du) <= 1.0 && abs(dv) <= 1.0) { ruleColor = uDecalColor[i]; ruleHit = true; }
        } else if (shape == 3) {
          float radius = 0.36;
          vec2 q = abs(vec2(du, dv)) - vec2(1.0 - radius);
          float rounded = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
          if (rounded <= 0.0) { ruleColor = uDecalColor[i]; ruleHit = true; }
        } else {
          float distance = sqrt(du * du + dv * dv);
          if (shape == 1) {
            if (distance <= 1.0 && distance >= face.z) { ruleColor = uDecalColor[i]; ruleHit = true; }
          } else if (distance <= 1.0) { ruleColor = uDecalColor[i]; ruleHit = true; }
        }
      }
    }
  }

  for (int i = 0; i < RULE_REGIONS; i++) {
    if (!ruleHit && i < uRegionCount) {
      vec3 d = ruleNormalized - uRegionCenter[i];
      int kind = uRegionKind[i];
      bool inside = false;
      if (kind == 1) {
        inside = length(d) <= uRegionRadial[i].x;
      } else if (kind == 2) {
        int axis = uRegionAxis[i];
        float radial = axis == 0 ? length(d.yz) : axis == 1 ? length(d.xz) : length(d.xy);
        float axial = ruleAxis(d, axis);
        inside = radial <= uRegionRadial[i].x && abs(axial) <= uRegionRadial[i].y * 0.5;
      } else {
        inside = abs(d.x) <= uRegionHalf[i].x && abs(d.y) <= uRegionHalf[i].y && abs(d.z) <= uRegionHalf[i].z;
      }
      if (inside) { ruleColor = uRegionColor[i]; ruleHit = true; }
    }
  }

  for (int i = 0; i < RULE_BLOCKS; i++) {
    if (!ruleHit && i < uBlockCount) {
      int axis = uBlockAxis[i];
      float t = (ruleAxis(vRuleLocal, axis) - ruleAxis(uRuleLow, axis)) / ruleAxis(uRuleSpan, axis);
      if (t >= uBlockRange[i].x && t <= uBlockRange[i].y) { ruleColor = uBlockColor[i]; ruleHit = true; }
    }
  }

  diffuseColor.rgb = ruleColor;
`;

function filled(count, make) {
  return new Array(count).fill(0).map(make);
}

/** 规则里的颜色是 sRGB 的 #rrggbb；着色器管线在 linear 空间，必须转换一次。 */
function linearChannel(value) {
  return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}

function setColor(target, rgb) {
  target.set(linearChannel(rgb[0]), linearChannel(rgb[1]), linearChannel(rgb[2]));
}

function emptyUniforms(caps) {
  return {
    uRuleLow: { value: new THREE.Vector3() },
    uRuleSpan: { value: new THREE.Vector3(1, 1, 1) },
    uRuleBase: { value: new THREE.Vector3(0.5, 0.5, 0.5) },
    uRuleFinish: { value: new THREE.Vector3() },

    uBlockCount: { value: 0 },
    uBlockAxis: { value: filled(caps.blocks, () => 2) },
    uBlockRange: { value: filled(caps.blocks, () => new THREE.Vector2()) },
    uBlockColor: { value: filled(caps.blocks, () => new THREE.Vector3()) },

    uRegionCount: { value: 0 },
    uRegionKind: { value: filled(caps.regions, () => 0) },
    uRegionAxis: { value: filled(caps.regions, () => 2) },
    uRegionCenter: { value: filled(caps.regions, () => new THREE.Vector3()) },
    uRegionHalf: { value: filled(caps.regions, () => new THREE.Vector3()) },
    uRegionRadial: { value: filled(caps.regions, () => new THREE.Vector2()) },
    uRegionColor: { value: filled(caps.regions, () => new THREE.Vector3()) },

    uDecalCount: { value: 0 },
    uDecalShape: { value: filled(caps.decals, () => 0) },
    uDecalAxis: { value: filled(caps.decals, () => 0) },
    uDecalU: { value: filled(caps.decals, () => 1) },
    uDecalV: { value: filled(caps.decals, () => 2) },
    uDecalCenter: { value: filled(caps.decals, () => new THREE.Vector2()) },
    uDecalRadius: { value: filled(caps.decals, () => new THREE.Vector2(1, 1)) },
    uDecalFace: { value: filled(caps.decals, () => new THREE.Vector3(0, 1, 0)) },
    uDecalColor: { value: filled(caps.decals, () => new THREE.Vector3()) },

    uTextureCount: { value: 0 },
    uTextureMap: { value: null },
    uTextureAxis: { value: filled(caps.textures, () => 0) },
    uTextureU: { value: filled(caps.textures, () => 1) },
    uTextureV: { value: filled(caps.textures, () => 2) },
    uTextureFace: { value: filled(caps.textures, () => new THREE.Vector2()) },
    uTextureRect: { value: filled(caps.textures, () => new THREE.Vector4(0, 0, 1, 1)) },
  };
}

/** 把 PartPaint（appearance-paint.js）的规则写进 uniforms。 */
function applyUniforms(uniforms, data) {
  uniforms.uRuleLow.value.set(data.low[0], data.low[1], data.low[2]);
  uniforms.uRuleSpan.value.set(data.span[0], data.span[1], data.span[2]);
  setColor(uniforms.uRuleBase.value, data.base);
  uniforms.uRuleFinish.value.set(data.finish?.roughness ?? 0, data.finish?.metalness ?? 0, data.finish ? 1 : 0);

  uniforms.uBlockCount.value = data.blocks.length;
  data.blocks.forEach((block, index) => {
    uniforms.uBlockAxis.value[index] = block.axis;
    uniforms.uBlockRange.value[index].set(block.from, block.to);
    setColor(uniforms.uBlockColor.value[index], block.color);
  });

  uniforms.uRegionCount.value = data.regions.length;
  data.regions.forEach((region, index) => {
    uniforms.uRegionKind.value[index] = region.kind;
    uniforms.uRegionAxis.value[index] = region.axis;
    uniforms.uRegionCenter.value[index].set(region.center[0], region.center[1], region.center[2]);
    uniforms.uRegionHalf.value[index].set(region.half[0], region.half[1], region.half[2]);
    uniforms.uRegionRadial.value[index].set(region.radius, region.height);
    setColor(uniforms.uRegionColor.value[index], region.color);
  });

  uniforms.uDecalCount.value = data.decals.length;
  data.decals.forEach((decal, index) => {
    uniforms.uDecalShape.value[index] = decal.shape;
    uniforms.uDecalAxis.value[index] = decal.axis;
    uniforms.uDecalU.value[index] = decal.u;
    uniforms.uDecalV.value[index] = decal.v;
    uniforms.uDecalCenter.value[index].set(decal.center[0], decal.center[1]);
    uniforms.uDecalRadius.value[index].set(decal.radius[0], decal.radius[1]);
    uniforms.uDecalFace.value[index].set(decal.face, decal.depth, decal.inner);
    setColor(uniforms.uDecalColor.value[index], decal.color);
  });

  const textures = data.textures || [];
  uniforms.uTextureCount.value = Math.min(1, textures.length);
  textures.forEach((texture, index) => {
    if (index === 0) uniforms.uTextureMap.value = ruleTexture(texture.src);
    uniforms.uTextureAxis.value[index] = texture.axis;
    uniforms.uTextureU.value[index] = texture.u;
    uniforms.uTextureV.value[index] = texture.v;
    uniforms.uTextureFace.value[index].set(texture.face, texture.depth);
    uniforms.uTextureRect.value[index].set(texture.center[0], texture.center[1], texture.size[0], texture.size[1]);
  });
}

/**
 * 生成/更新一个"规则材质"。
 * 同一个零件反复调色时复用同一个材质 + 同一份 program，只改 uniform 值。
 * @param {object} data shaderUniforms(paint) 的结果
 * @param {THREE.Material|null} reuse 上一次的材质
 */
// 按 MJCF material 名给的 PBR 档位：外壳哑光、关节/结构件偏金属、黑色件带一点清漆感。
// 之前所有零件共用 roughness .62 / metalness .12，机器人整体像一层塑料壳。
export const PBR_ROLES = {
  metal: { roughness: .34, metalness: .82 },
  white: { roughness: .4, metalness: .06 },
  gray: { roughness: .46, metalness: .26 },
  black: { roughness: .36, metalness: .48 },
};
export const PBR_DEFAULT = { roughness: .48, metalness: .16 };
export const pbrFor = (role) => PBR_ROLES[role] || PBR_DEFAULT;

// 在色调映射之前为机身补光，按分区着色后的底色计算，保留材质间的明暗差异。
export function applyRobotLighting(shader) {
  shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>",
    `outgoingLight += 0.32 * totalDiffuse + 0.12 * diffuseColor.rgb;
    #include <opaque_fragment>`);
}

export function ruleMaterial(data, reuse = null, role = null) {
  const caps = {
    blocks: capFor(data.blocks.length),
    regions: capFor(data.regions.length),
    decals: capFor(data.decals.length),
    textures: capFor(data.textures?.length || 0),
  };
  const key = `appearance-rules-v2:${caps.blocks}:${caps.regions}:${caps.decals}:${caps.textures}`;

  if (reuse?.userData?.ruleKey === key) {
    // 容量没变：uniform 对象被 program 直接引用着，就地改值即可，不重编译。
    applyUniforms(reuse.userData.uniforms, data);
    const next = pbrFor(role);
    reuse.roughness = next.roughness;
    reuse.metalness = next.metalness;
    return reuse;
  }

  const uniforms = emptyUniforms(caps);
  applyUniforms(uniforms, data);

  const pbr = pbrFor(role);
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: pbr.roughness, metalness: pbr.metalness,
  });
  material.userData.ruleKey = key;
  material.userData.uniforms = uniforms;
  material.customProgramCacheKey = () => key;
  material.onBeforeCompile = (shader) => {
    applyRobotLighting(shader);
    Object.assign(shader.uniforms, material.userData.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VERTEX_DECLARATION}`)
      .replace("#include <begin_vertex>", VERTEX_BODY);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${fragmentDeclaration(caps)}`)
      .replace("#include <color_fragment>", FRAGMENT_BODY)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\nif (uRuleFinish.z > 0.5 && ruleHit) roughnessFactor = uRuleFinish.x;`)
      .replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>\nif (uRuleFinish.z > 0.5 && ruleHit) metalnessFactor = uRuleFinish.y;`);
  };
  return material;
}
