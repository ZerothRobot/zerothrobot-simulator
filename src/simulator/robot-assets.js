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

const robotCache = new Map();

// 外观来自 roborigo-appearance：多色三段渐变 + 按连杆指定整件颜色。
// appearances.json 由 roborigo-appearance/tools/sync_web.py 生成并入库，
// 构建时不依赖兄弟仓库。
export const APPEARANCE_SKINS = appearanceManifest.skins;
export const DEFAULT_APPEARANCE = appearanceManifest.default;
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

// 分区色块缓存：同一几何体可能被左右对称的多个连杆共用，
// 不同配色时必须先克隆，避免互相污染。
const blockCache = new WeakMap();

// 按连杆解析配色：parts[link] 优先，否则取语义组；accents 是整件覆盖的简写。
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
  if (mesh.material.vertexColors) {
    // 从"有分区"切回"纯色"：材质必须换回不带顶点色的版本，否则旧色块还会显示。
    mesh.material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(color), roughness: .62, metalness: .12, flatShading: true,
    });
    return;
  }
  mesh.material.color.set(color);
}

// 硬边界分区：按三角形质心落在哪个块里整片换色。多色打印就是这种边界，没有渐变。
function paintBlocks(mesh, part) {
  const signature = JSON.stringify([part.color, part.blocks, part.regions, part.decals]);
  let geometry = mesh.geometry;
  if (blockCache.has(geometry) && blockCache.get(geometry) !== signature) {
    geometry = geometry.clone();
    mesh.geometry = geometry;
  }
  if (blockCache.get(geometry) === signature) {
    if (!mesh.material.vertexColors) {
      mesh.material = mesh.material.clone();
      mesh.material.vertexColors = true;
    }
    mesh.material.color.set(0xffffff);
    return;
  }

  // 索引几何体在共享顶点处无法切硬边界，先展开成非索引（只有带分区的零件才付这个代价）。
  if (geometry.index) {
    geometry = geometry.toNonIndexed();
    geometry.computeBoundingBox();
    mesh.geometry = geometry;
  }
  const position = geometry.attributes?.position;
  if (!position) return;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const base = new THREE.Color(part.color);
  const blocks = (part.blocks || []).map((block) => ({
    axis: block.axis,
    from: block.from,
    to: block.to,
    color: new THREE.Color(block.color),
  }));
  // 体积区域：盒/球/柱，坐标是该零件包围盒归一化到 -0.5~0.5 后的位置。
  // 比色带灵活，能单独给肩甲、护膝、脚掌这类"零件内的一块"上色。
  const regions = (part.regions || []).map((region) => ({
    type: region.type || "box",
    axis: region.axis || "z",
    center: region.center || [0, 0, 0],
    size: region.size || [0.6, 0.6, 0.6],
    radius: region.radius ?? 0.28,
    height: region.height ?? 1,
    color: new THREE.Color(region.color),
  }));
  const insideRegion = (region, n) => {
    const [cx, cy, cz] = region.center;
    const [dx, dy, dz] = [n.x - cx, n.y - cy, n.z - cz];
    if (region.type === "sphere") return Math.hypot(dx, dy, dz) <= region.radius;
    if (region.type === "cylinder") {
      const radial = region.axis === "x" ? Math.hypot(dy, dz) : region.axis === "y" ? Math.hypot(dx, dz) : Math.hypot(dx, dy);
      const axial = region.axis === "x" ? dx : region.axis === "y" ? dy : dz;
      return radial <= region.radius && Math.abs(axial) <= region.height / 2;
    }
    const half = [region.size[0] / 2, region.size[1] / 2, region.size[2] / 2];
    return Math.abs(dx) <= half[0] && Math.abs(dy) <= half[1] && Math.abs(dz) <= half[2];
  };
  const span = {
    x: Math.max(1e-6, box.max.x - box.min.x),
    y: Math.max(1e-6, box.max.y - box.min.y),
    z: Math.max(1e-6, box.max.z - box.min.z),
  };
  const min = { x: box.min.x, y: box.min.y, z: box.min.z };
  // 表面图案：直接把贴片形状投到零件表面，给落在范围内的三角形换色（不新增几何）。
  const decals = (part.decals || []).map((decal) => {
    const [uAxis, vAxis] = DECAL_AXES[decal.axis] || DECAL_AXES.z;
    const sign = decal.side === "-" ? -1 : 1;
    const face = sign > 0 ? box.max[decal.axis] : box.min[decal.axis];
    const baseSize = Math.min(span[uAxis], span[vAxis]);
    const sizeU = baseSize * (decal.size ?? 0.2) / span[uAxis];
    const sizeV = decal.aspect ? sizeU * span[uAxis] / (span[vAxis] * decal.aspect) : sizeU * span[uAxis] / span[vAxis];
    return {
      shape: decal.shape || "circle",
      sign,
      axis: decal.axis,
      uAxis,
      vAxis,
      face,
      depthLimit: span[decal.axis] * 0.14,
      u: decal.u ?? 0,
      v: decal.v ?? 0,
      radiusU: sizeU / 2,
      radiusV: sizeV / 2,
      inner: decal.inner ?? 0.62,
      color: new THREE.Color(decal.color),
    };
  });
  const insideDecal = (decal, c, n) => {
    if (Math.abs(c[decal.axis] - decal.face) > decal.depthLimit) return false;
    const du = (n[decal.uAxis] - decal.u) / Math.max(1e-6, decal.radiusU);
    const dv = (n[decal.vAxis] - decal.v) / Math.max(1e-6, decal.radiusV);
    const distance = Math.hypot(du, dv);
    if (decal.shape === "ring") return distance <= 1 && distance >= decal.inner;
    if (decal.shape === "square" || decal.shape === "bar") return Math.abs(du) <= 1 && Math.abs(dv) <= 1;
    return distance <= 1;
  };
  const attribute = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 3) {
    const centroid = {
      x: (position.getX(i) + position.getX(i + 1) + position.getX(i + 2)) / 3,
      y: (position.getY(i) + position.getY(i + 1) + position.getY(i + 2)) / 3,
      z: (position.getZ(i) + position.getZ(i + 1) + position.getZ(i + 2)) / 3,
    };
    let color = base;
    const n = {
      x: (centroid.x - min.x) / span.x - 0.5,
      y: (centroid.y - min.y) / span.y - 0.5,
      z: (centroid.z - min.z) / span.z - 0.5,
    };
    // 表面图案 > 体积区域 > 色带 > 底色。
    const decal = decals.find((entry) => insideDecal(entry, centroid, n));
    const region = decal ? null : regions.find((entry) => insideRegion(entry, n));
    if (decal) {
      color = decal.color;
    } else if (region) {
      color = region.color;
    } else {
      for (const block of blocks) {
        const t = (centroid[block.axis] - min[block.axis]) / span[block.axis];
        if (t >= block.from && t <= block.to) { color = block.color; break; }
      }
    }
    for (let v = 0; v < 3; v += 1) {
      attribute[(i + v) * 3] = color.r;
      attribute[(i + v) * 3 + 1] = color.g;
      attribute[(i + v) * 3 + 2] = color.b;
    }
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(attribute, 3));
  blockCache.set(geometry, signature);
  if (!mesh.material.vertexColors) {
    mesh.material = mesh.material.clone();
    mesh.material.vertexColors = true;
  }
  mesh.material.color.set(0xffffff);
}

// ---------- 贴片图形（圆/环/方/条） ----------
// 贴在零件表面的简单几何，独立上色：用来做反应炉、徽标、警示条这类"无厚度图案"。
// 仿真里是浮起 thickness 的薄面；3MF 里会导出成实体薄片。
const DECAL_GROUPS = new WeakMap();
const DECAL_AXES = {
  // 法向轴: [面内横向轴, 面内纵向轴]
  x: ["y", "z"],
  y: ["x", "z"],
  z: ["x", "y"],
};

function disposeDecals(linkNode) {
  const existing = DECAL_GROUPS.get(linkNode);
  if (!existing) return;
  existing.traverse((node) => {
    if (!node.isMesh) return;
    node.geometry.dispose();
    node.material.dispose();
  });
  linkNode.remove(existing);
  DECAL_GROUPS.delete(linkNode);
}

function localBoxOf(linkNode) {
  linkNode.updateWorldMatrix(true, true);
  const world = new THREE.Box3().setFromObject(linkNode);
  if (world.isEmpty()) return null;
  const inverse = new THREE.Matrix4().copy(linkNode.matrixWorld).invert();
  const corner = new THREE.Vector3();
  const box = new THREE.Box3();
  for (const x of [world.min.x, world.max.x]) {
    for (const y of [world.min.y, world.max.y]) {
      for (const z of [world.min.z, world.max.z]) {
        box.expandByPoint(corner.set(x, y, z).applyMatrix4(inverse));
      }
    }
  }
  return box;
}

function decalGeometry(decal, size) {
  const inner = decal.inner ?? 0.62;
  const aspect = decal.aspect ?? 1;
  switch (decal.shape) {
    case "ring":
      return new THREE.RingGeometry(size * 0.5 * inner, size * 0.5, 40);
    case "square":
      return new THREE.PlaneGeometry(size, size / aspect);
    case "bar":
      return new THREE.PlaneGeometry(size, Math.max(0.004, size / aspect));
    case "circle":
    default:
      return new THREE.CircleGeometry(size * 0.5, 40);
  }
}

function buildDecals(linkNode, part) {
  disposeDecals(linkNode);
  if (!part.decals?.length) return;
  const box = localBoxOf(linkNode);
  if (!box) return;
  const group = new THREE.Group();
  group.name = "appearance-decals";
  for (const decal of part.decals) {
    const [uAxis, vAxis] = DECAL_AXES[decal.axis] || DECAL_AXES.z;
    const spanU = box.max[uAxis] - box.min[uAxis];
    const spanV = box.max[vAxis] - box.min[vAxis];
    const base = Math.min(spanU, spanV);
    if (!(base > 0)) continue;
    const size = base * clamp01(decal.size, 0.02, 1);
    const geometry = decalGeometry(decal, size);
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(decal.color),
      flatShading: true,
      metalness: .12,
      roughness: .62,
      // 贴面与壳体共面时避免 z-fighting。
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.renderOrder = 2;
    const thickness = decal.thickness ?? 0.004;
    const sign = decal.side === "-" ? -1 : 1;
    const face = sign > 0 ? box.max[decal.axis] : box.min[decal.axis];
    const uCenter = (box.max[uAxis] + box.min[uAxis]) / 2;
    const vCenter = (box.max[vAxis] + box.min[vAxis]) / 2;
    mesh.position[decal.axis] = face + sign * (thickness * 0.5 + 0.0015);
    mesh.position[uAxis] = uCenter + (decal.u ?? 0) * spanU;
    mesh.position[vAxis] = vCenter + (decal.v ?? 0) * spanV;
    // 默认几何法向 +Z，转到目标轴。
    if (decal.axis === "x") mesh.rotation.y = sign > 0 ? Math.PI / 2 : -Math.PI / 2;
    else if (decal.axis === "y") mesh.rotation.x = sign > 0 ? -Math.PI / 2 : Math.PI / 2;
    else if (sign < 0) mesh.rotation.y = Math.PI;
    group.add(mesh);
  }
  if (group.children.length === 0) return;
  linkNode.add(group);
  DECAL_GROUPS.set(linkNode, group);
}

function clamp01(value, low, high) {
  return Math.min(high, Math.max(low, Number(value) || low));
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
    if (part.blocks.length || part.regions?.length || part.decals?.length) paintBlocks(node, part);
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

export async function robotPackage(key, onProgress) {
  if (!robotCache.has(key)) {
    const task = (async () => {
      const scenePath = robots[key].scene;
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
    robotCache.set(key, task);
    task.catch(() => robotCache.delete(key));
  }
  return robotCache.get(key);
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
