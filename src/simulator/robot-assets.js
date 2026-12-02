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

const robotCache = new Map();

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

      // 渲染网格：一个索引化二进制包（顶点无损、无冗余法线）。
      const renderBytes = await fetchBinary(assetUrl(`${directory}meshes.bin`), (progress) => onProgress?.(progress, "meshes.bin"));
      const render = parseMeshPack(renderBytes);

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
  const materialColors = { metal: 0xe0e8e8, black: 0x1c242c, white: 0xf2f4f5, gray: 0xabb1c5 };
  const group = new THREE.Group(), nodes = new Map();

  function visit(body) {
    const name = attribute(body, "name");
    if (!name) return;
    const node = new THREE.Group();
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
