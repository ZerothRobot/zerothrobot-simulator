// M1-EDU / Bridge 的固定商品外观。
// Roborigo 的可换皮肤仍由 appearances.json + robot-assets.js 负责；这里不读取皮肤偏好，
// 只描述另外两款机器人的机身配色、黑色面罩、鞋底灯带与独立 PBR 档位。

import { PRODUCT_BRAND_DECALS } from "./product-brand.js";

const M1_GRAPHITE = {
  id: "m1-edu-product",
  finish: "matte",
  glow: .35,
  groups: {
    body: { color: "#727474" },
    torso: { color: "#727474" },
    pelvis: { color: "#414446" },
    head: { color: "#565a58" },
    thigh: { color: "#4b4e50" },
    knee: { color: "#2b2e31" },
    ankle: { color: "#414548" },
    foot: { color: "#565a58" },
    upperArm: { color: "#727474" },
    forearm: { color: "#606362" },
    details: { color: "#eef2f2" },
  },
  parts: {
    // 网站公司标志直接采样进胸甲材质，不使用悬浮平面。
    base_link: { color: "#707270", textures: [PRODUCT_BRAND_DECALS.m1Edu] },
    head_pitch_link: {
      color: "#565a58",
      regions: [{ type: "box", center: [.34, 0, .02], size: [.38, .78, .66], color: "#080a0b" }],
      finish: { roughness: .15, metalness: .36 },
    },
    left_arm_elbow_roll_link: {
      color: "#585c5e",
      blocks: [{ axis: "y", from: .7, to: 1, color: "#85898b" }],
    },
    right_arm_elbow_roll_link: {
      color: "#585c5e",
      blocks: [{ axis: "y", from: 0, to: .3, color: "#85898b" }],
    },
  },
};

const M3_SILVER = {
  id: "m3-product",
  finish: "matte",
  glow: .45,
  groups: {
    body: { color: "#e0e3e5" },
    torso: { color: "#e5e7e9" },
    pelvis: { color: "#c9ced2" },
    head: { color: "#dfe2e4" },
    thigh: { color: "#d8dbde" },
    knee: { color: "#c2c7cc" },
    ankle: { color: "#d5d9dc" },
    foot: { color: "#e0e3e5" },
    upperArm: { color: "#d8dbdd" },
    forearm: { color: "#ccd1d4" },
    details: { color: "#c8f7ff" },
  },
  parts: {
    waist_yaw_link: { color: "#e0e3e5", textures: [PRODUCT_BRAND_DECALS.bridge] },
    // 商品图的银色头壳 + 黑色正面屏幕；区域使用零件归一化坐标，不改物理网格。
    head_link: {
      color: "#dfe2e4",
      // 上沿止于帽檐下方，正面区域居中；帽壳和背面仍保留银色。
      regions: [{ type: "box", center: [.34, 0, -.13], size: [.38, .72, .54], color: "#0b1015" }],
      // 只有命中的黑色面罩使用局部清漆 PBR，银色头壳仍保持缎面。
      finish: { roughness: .16, metalness: .32 },
      decals: [
        { axis: "x", u: -.18, v: -.03, size: .089, aspect: .68, color: "#e8fcff", shape: "rounded" },
        { axis: "x", u: .18, v: -.03, size: .089, aspect: .68, color: "#e8fcff", shape: "rounded" },
      ],
    },
    // 手部包含在肘零件末端，左右分别涂黑；前臂其余区域仍为银色。
    left_elbow_pitch_link: {
      color: "#ccd1d4",
      blocks: [{ axis: "x", from: .68, to: 1, color: "#11171c" }],
      finish: { roughness: .24, metalness: .22 },
    },
    right_elbow_pitch_link: {
      color: "#ccd1d4",
      blocks: [{ axis: "x", from: .68, to: 1, color: "#11171c" }],
      finish: { roughness: .24, metalness: .22 },
    },
    // 左右脚在鞋底附近保留一条很浅的冷白灯带。
    left_ankle_roll_link: {
      color: "#e0e3e5",
      blocks: [{ axis: "z", from: .08, to: .16, color: "#c9f8ff" }],
    },
    right_ankle_roll_link: {
      color: "#e0e3e5",
      blocks: [{ axis: "z", from: .08, to: .16, color: "#c9f8ff" }],
    },
  },
};

const PRODUCT_APPEARANCES = { m1Edu: M1_GRAPHITE, bridge: M3_SILVER };
export const productAppearanceFor = (robotKey) => PRODUCT_APPEARANCES[robotKey] || null;

// applyAppearance 先提供统一的取色与规则着色，再用这里的档位恢复商品图的材质反差。
// M1 是中性石墨漆配局部反光面罩；Bridge 是银灰缎面壳。两者都不走 Roborigo 的彩色金属漆参数。
const PRODUCT_FINISH = {
  m1Edu: {
    default: { roughness: .5, metalness: .18, env: .48 },
    metal: { roughness: .46, metalness: .22, env: .52 },
    gray: { roughness: .52, metalness: .16, env: .44 },
    black: { roughness: .42, metalness: .2, env: .48 },
    white: { roughness: .6, metalness: .08, env: .36 },
    head: { roughness: .34, metalness: .18, env: .62 },
  },
  bridge: {
    default: { roughness: .54, metalness: .16, env: .55 },
    metal: { roughness: .46, metalness: .32, env: .58 },
    gray: { roughness: .56, metalness: .18, env: .52 },
    black: { roughness: .44, metalness: .1, env: .46 },
    white: { roughness: .6, metalness: .08, env: .44 },
    head: { roughness: .4, metalness: .1, env: .56 },
  },
};

function linkNameOf(node) {
  let cursor = node;
  while (cursor) {
    if (cursor.name) return cursor.name;
    cursor = cursor.parent;
  }
  return "";
}

export function applyProductMaterialFinish(group, robotKey) {
  const preset = PRODUCT_FINISH[robotKey];
  if (!preset) return;
  group.traverse((node) => {
    if (!node.isMesh) return;
    const material = node.material;
    const role = node.userData.pbr;
    const head = /head/i.test(linkNameOf(node));
    const finish = head ? preset.head : preset[role] || preset.default;
    material.roughness = finish.roughness;
    material.metalness = finish.metalness;
    material.envMapIntensity = finish.env;
  });
}
