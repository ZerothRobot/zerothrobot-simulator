// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    加载机器人 MJCF 与网格，构建 Three.js 节点树并释放几何与材质。
 *
 * 网格来源：
 *    渲染网格来自单个索引化网格包 `meshes.bin`（由 scripts/pack-meshes.mjs 生成）；
 *    物理只用那些仍被碰撞 geom 引用的 STL，通过 MjVFS 交给 MuJoCo。
 *    两者分离后，渲染不再需要下载逐件 STL，MJCF 也不再为纯视觉网格读取文件。
 */

import * as THREE from "three";

import { fetchBinary } from "../shared/binary.js";
import { applyTransform, assetUrl, attribute, vector } from "../shared/mjcf.js";
import { parseMeshPack } from "./mesh-pack.js";
import { stripVisualMeshes } from "./physics-xml.js";
import { robots } from "./config.js";
import appearanceManifest from "./appearances.json";
import { PartPaint, shaderUniforms } from "./appearance-paint.js";
import { ruleMaterial } from "./appearance-rules.js";

const robotCache = new Map();

// 外观来自 roborigo-appearance：多色三段渐变 + 按连杆指定整件颜色。
// appearances.json 由 roborigo-appearance/tools/sync_web.py 生成并入库，
// 构建时不依赖兄弟仓库。
export const APPEARANCE_SKINS = appearanceManifest.skins;
export const DEFAULT_APPEARANCE = appearanceManifest.default;
// 配色规则在着色器里逐片元求值（appearance-rules.js），这里只按连杆把规则装进材质。
const SKIN_BY_ID = new Map(APPEARANCE_SKINS.map((skin) => [skin.id, skin]));
export function appearanceSkin(key) {
  // 允许直接传入外观对象：调色台预览与「导入外观」都走这条路径。
  if (key && typeof key === "object") return key;
  return SKIN_BY_ID.get(key) || SKIN_BY_ID.get(DEFAULT_APPEARANCE) || APPEARANCE_SKINS[0];
}

// 中性灰阶按亮度映射到配色 ramps；带饱和度的语义件（标记/传感器）保持原色。
function shellKey(base) {
  const max = Math.max(...base), min = Math.min(...base);
  if (max - min > 0.12) return null;
  const light = (max + min) / 2;
  return light > 0.8 ? "white" : light > 0.5 ? "metal" : light > 0.25 ? "gray" : "black";
}

// 一条网格所属的连杆名：向上找最近的具名节点（buildRobot 里按 MJCF body 名建组）。
function linkNameOf(node) {
  let cursor = node;
  while (cursor) {
    if (cursor.name) return cursor.name;
    cursor = cursor.parent;
  }
  return null;
}

// 细分语义组：越靠前越具体，找不到就退到大类，最后退到 body。
// 这样皮肤既能只写 body/legs/arms，也能细到"大腿/小腿/脚掌、上臂/小臂"。
const GROUP_CHAINS = [
  [/foot|toe|sole/, ["foot", "ankle", "legs", "body"]],
  [/ankle/, ["ankle", "foot", "legs", "body"]],
  [/knee/, ["knee", "legs", "body"]],
  [/thigh/, ["thigh", "legs", "body"]],
  [/elbow/, ["forearm", "arms", "body"]],
  [/arm|shoulder|wrist|hand/, ["upperArm", "arms", "body"]],
  [/head|neck/, ["head", "body"]],
  [/torso|chest/, ["torso", "body"]],
  [/pelvis|hip|waist/, ["pelvis", "body"]],
];

function groupChain(link) {
  const name = String(link || "").toLowerCase();
  for (const [pattern, chain] of GROUP_CHAINS) if (pattern.test(name)) return chain;
  return ["body"];
}

function groupOfLink(link) {
  return groupChain(link)[0];
}

// 按优先级在皮肤里找第一个有定义的组。
function groupEntry(skin, link) {
  for (const key of groupChain(link)) {
    const entry = skin.groups?.[key];
    if (entry?.color) return entry;
  }
  return skin.groups?.body;
}

// 按连杆解析配色：parts[link] 优先，否则取语义组；accents 是整件覆盖的简写。
// 必须把 blocks / regions / decals 一起透传——漏掉任何一项都表现为"某个功能完全不生效"。
function resolvePart(skin, link) {
  const accent = skin.accents?.[link] || Object.entries(skin.accents || {})
    .find(([key]) => key.toLowerCase() === String(link).toLowerCase())?.[1];
  if (accent) return { color: accent, blocks: [], regions: [], decals: [] };
  const part = skin.parts?.[link] || Object.entries(skin.parts || {})
    .find(([key]) => key.toLowerCase() === String(link).toLowerCase())?.[1];
  if (part) {
    const group = groupEntry(skin, link);
    return { color: part.color || group?.color, blocks: part.blocks || [], regions: part.regions || [], decals: part.decals || [] };
  }
  const group = groupEntry(skin, link);
  return { color: group?.color, blocks: group?.blocks || [], regions: group?.regions || [], decals: group?.decals || [] };
}

function setFlat(mesh, color) {
  if (mesh.material?.userData?.ruleKey) {
    // 从"有规则"切回"纯色"：必须换回普通材质，否则着色器还在按规则求值。
    const previous = mesh.material;
    mesh.material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(color), roughness: .62, metalness: .12, flatShading: true,
    });
    previous.dispose();
    return;
  }
  mesh.material.color.set(color);
}

// 硬边界图案/色块：规则的解析形式在 appearance-paint.js，颜色的求值在着色器里
// （appearance-rules.js）。不再往几何上烘顶点色——颜色边界是解析曲线，
// 换皮肤也不重建几何。导出端用同一条边界去切几何，参数同源。
function applyRules(mesh, part) {
  const geometry = mesh.geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const paint = new PartPaint(part, [box.min.x, box.min.y, box.min.z], [box.max.x, box.max.y, box.max.z]);
  const next = ruleMaterial(shaderUniforms(paint), mesh.material?.userData?.ruleKey ? mesh.material : null);
  if (mesh.material !== next) mesh.material = next;
}

export function applyAppearance(group, key) {
  const skin = appearanceSkin(key);
  const listedLinks = new Set([
    ...Object.keys(skin.parts || {}),
    ...Object.keys(skin.accents || {}),
  ].map((name) => name.toLowerCase()));
  group.traverse((node) => {
    if (!node.isMesh) return;
    const role = node.userData.paint || (node.userData.paintBase ? shellKey(node.userData.paintBase) : null);
    const link = linkNameOf(node);
    // 语义件（传感器/标记/纯色件）默认保持原色；但皮肤里点名指定的零件必须能改色，
    // 否则"某些件改不动"——那类件往往正是饱和度较高的关节盖、脚垫。
    const explicit = Boolean(link) && listedLinks.has(String(link).toLowerCase());
    if (!role && !explicit) return;
    const part = resolvePart(skin, link);
    if (!part.color) return;
    if (part.blocks.length || part.regions?.length || part.decals?.length) applyRules(node, part);
    else setFlat(node, part.color);
  });
}
async function fetchXml(path) {
  const response = await fetch(assetUrl(path));
  if (!response.ok) throw new Error(`资源加载失败 (${response.status}): ${path}`);
  if (response.headers.get("content-type")?.includes("text/html")) {
    throw new Error(`资源 ${path} 返回了网页而非文件，请刷新页面或重启仿真服务`);
  }
  return response.text();
}

export async function robotPackage(key, onProgress, scenePath = robots[key].scene) {
  const cacheKey = `${key}:${scenePath}`;
  if (!robotCache.has(cacheKey)) {
    const task = (async () => {
      const xml = await fetchXml(scenePath);
      const document = new DOMParser().parseFromString(xml, "text/xml");
      if (document.querySelector("parsererror") || document.documentElement.tagName !== "mujoco") {
        throw new Error(`机器人场景 XML 无效：${scenePath}`);
      }
      const directory = scenePath.slice(0, scenePath.lastIndexOf("/") + 1);
      const meshDir = document.querySelector("compiler")?.getAttribute("meshdir") || "";
      const meshPrefix = meshDir === "." || !meshDir ? "" : `${meshDir}/`;
      const physics = stripVisualMeshes(xml);

      // 渲染网格：一个索引化二进制包（int16 量化 + meshopt 编码、无冗余法线）。
      const renderBytes = await fetchBinary(assetUrl(`${directory}meshes.bin`), (progress) => onProgress?.(progress, "meshes.bin"));
      const render = await parseMeshPack(renderBytes);

      // 物理网格：仅碰撞 geom 仍引用的 STL。
      const meshes = await Promise.all(physics.physicsMeshFiles.map(async (file) => ({
        file,
        bytes: await fetchBinary(assetUrl(directory + meshPrefix + file), (progress) => onProgress?.(progress, file)),
      })));

      return { xml, document, render, meshes, physicsXml: physics.xml };
    })();
    robotCache.set(cacheKey, task);
    task.catch(() => robotCache.delete(cacheKey));
  }
  return robotCache.get(cacheKey);
}

export function disposeRobot(group) {
  const materials = new Set();
  group.traverse((node) => {
    if (node.isMesh) for (const material of [node.material].flat()) materials.add(material);
  });
  materials.forEach((material) => material.dispose());
  group.clear();
}

export function buildRobot(asset) {
  if (!asset.renderMeshes) {
    asset.renderMeshes = new Map();
    for (const [name, { positions, indices }] of asset.render) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      geometry.computeBoundingSphere();
      asset.renderMeshes.set(name, new THREE.Mesh(geometry));
    }
  }
  const meshes = asset.renderMeshes;
  const document = asset.document || (asset.document = new DOMParser().parseFromString(asset.xml, "text/xml"));
  // 初始色取自默认皮肤的语义组底色，真正的配色由 applyAppearance 落到材质/分区色块上。
  const defaultBody = appearanceSkin(DEFAULT_APPEARANCE).groups?.body?.color || "#b8c0c8";
  const materialColors = {
    metal: defaultBody,
    white: appearanceSkin(DEFAULT_APPEARANCE).groups?.head?.color || defaultBody,
    gray: appearanceSkin(DEFAULT_APPEARANCE).groups?.legs?.color || defaultBody,
    black: "#20242a",
  };
  const group = new THREE.Group(), nodes = new Map();

  function visit(body) {
    const name = attribute(body, "name");
    if (!name) return;
    const node = new THREE.Group();
    // 具名节点是外观按连杆取色的依据（applyAppearance 向上找最近的具名祖先）。
    node.name = name;
    nodes.set(name, node);
    group.add(node);
    for (const geom of body.children) {
      if (geom.tagName !== "geom" || !geom.hasAttribute("mesh")) continue;
      // 同一网格同时存在视觉与碰撞副本时，只保留视觉副本。
      if (geom.getAttribute("contype") !== "0" && [...body.children].some((other) =>
        other !== geom && other.tagName === "geom" && other.getAttribute("mesh") === geom.getAttribute("mesh")
        && other.getAttribute("contype") === "0")) continue;
      const source = meshes.get(attribute(geom, "mesh"));
      if (!source) throw new Error(`缺少机器人网格：${attribute(geom, "mesh")}`);
      const mesh = source.clone(true);
      const rgba = vector(attribute(geom, "rgba"), 4, null);
      mesh.traverse((child) => {
        if (!child.isMesh) return;
        child.userData.paint = rgba ? null : (attribute(geom, "material") || null);
        child.userData.paintBase = rgba ? [rgba[0], rgba[1], rgba[2]] : null;
        child.material = new THREE.MeshStandardMaterial({
          color: rgba ? new THREE.Color(rgba[0], rgba[1], rgba[2]) : materialColors[attribute(geom, "material")] ?? 0xb8c0c8,
          roughness: .62,
          metalness: .12,
          // 网格包不含法线；用屏幕空间导数重算面法线，保持与 STL 逐面法线一致的外观。
          flatShading: true,
        });
        child.castShadow = true;
      });
      applyTransform(mesh, geom);
      node.add(mesh);
    }
    for (const child of body.children) if (child.tagName === "body") visit(child);
  }

  for (const body of document.querySelectorAll("worldbody > body")) visit(body);
  return { group, nodes };
}
