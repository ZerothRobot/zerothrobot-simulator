// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    把机器人 MJCF 引用的 STL 网格打包成单个索引化二进制，供浏览器渲染使用。
 *
 * 为什么这么做：
 *    二进制 STL 是"三角形汤"，每个三角形固定 50 字节（12 法线 + 36 三顶点 + 2 属性），
 *    相邻三角形共用的顶点被反复记录（实测复用率 6~8 倍），其中的法线也可以丢弃——
 *    渲染端用折痕法线从几何重算。因此转成「顶点表 + 索引表 + 丢法线」后，
 *    顶点坐标仍取原值（float32 无损），体积却大幅下降。
 *
 * 降面（只影响渲染，不影响物理）：
 *    CAD 导出的 STL 面数远超屏幕需要：origo_rl_jax 12 个连杆各 ~11.98 万面，
 *    合计 150 万面 / 71.6 MB，量化后 meshes.bin 仍有 7.44 MB（gz 4.83 MB），
 *    是冷启动里最大的单个请求。这里用 meshoptimizer 二次误差简化把渲染面数压到
 *    误差上限允许的程度（实测 0.4 mm → 20.4 万面，gz 0.88 MB，约 5.5x）。
 *    物理侧不受影响：碰撞网格由 scripts/pack-physics-meshes.mjs 从全分辨率 STL
 *    单独生成（4000 面 + 1 mm 误差），policy 的接触行为逐位不变。
 *    原始 STL 也不改写，渲染质量需要回调时改下面的常量重跑即可。
 *
 * 输出：public/robot/<robot>/meshes.bin 与同名 .gz
 *
 * 用法：
 *    node scripts/pack-meshes.mjs
 *    node scripts/pack-meshes.mjs --force
 */

import { existsSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { MeshoptSimplifier } from "meshoptimizer";

import { indexMesh, packMeshes, readStl } from "./mesh-pack-core.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const force = process.argv.includes("--force");
const raw = process.argv.includes("--raw");
const onlyIndex = process.argv.indexOf("--only");
const only = onlyIndex === -1 ? null : process.argv[onlyIndex + 1];
if (onlyIndex !== -1 && !only) throw new Error("--only requires a robot directory name");

/**
 * 渲染降面口径。
 *  - 误差上限 0.4 mm：机器人站高约 360 mm，桌面 900 px 高视口里机器人占 ~500 px，
 *    1 px ≈ 0.7 mm，手机上更粗 —— 0.4 mm 在任何视口下都小于一个像素；
 *  - 面数下限 2000：小件（脚掌、传感器等）原样保留，细节不被抹平；
 *  - 目标比例 3%：只是"别降过头"的兜底，实际面数由误差上限决定。
 */
const RENDER_MAX_ERROR_METERS = 0.0004;
const RENDER_MIN_TRIANGLES = 2000;
const RENDER_TARGET_RATIO = 0.03;

await MeshoptSimplifier.ready;

function extentOf(vertices) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = vertices[i + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  return Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
}

/** 简化后的索引仍指向原顶点表，这里把没用到的顶点剔掉，否则量化包白背一堆死顶点。 */
function compactVertices(vertices, indices) {
  const remap = new Int32Array(vertices.length / 3).fill(-1);
  const kept = [];
  const compacted = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i += 1) {
    const old = indices[i];
    if (remap[old] === -1) {
      remap[old] = kept.length / 3;
      kept.push(vertices[old * 3], vertices[old * 3 + 1], vertices[old * 3 + 2]);
    }
    compacted[i] = remap[old];
  }
  return { vertices: Float32Array.from(kept), indices: compacted };
}

function simplifyForRender(vertices, indices, triangles) {
  if (triangles <= RENDER_MIN_TRIANGLES) return { vertices, indices, triangles, error: 0 };
  const extent = extentOf(vertices);
  const target = Math.max(RENDER_MIN_TRIANGLES, Math.round(triangles * RENDER_TARGET_RATIO)) * 3;
  const [simplified, error] = MeshoptSimplifier.simplify(
    indices, vertices, 3, Math.min(indices.length, target), RENDER_MAX_ERROR_METERS / extent, [],
  );
  if (!simplified.length) return { vertices, indices, triangles, error: 0 };
  const compacted = compactVertices(vertices, simplified);
  return {
    vertices: compacted.vertices,
    indices: compacted.indices,
    triangles: simplified.length / 3,
    error: error * extent,
  };
}

async function newest(paths) {
  const times = await Promise.all(paths.map(async (path) => (await stat(path)).mtimeMs));
  return Math.max(...times);
}

async function packRobot(directory) {
  const files = (await readdir(directory)).filter((name) => /\.xml$/i.test(name));
  if (files.length !== 1) throw new Error(`${directory} 下应恰有一个 MJCF，实际 ${files.length} 个`);
  const xml = await readFile(join(directory, files[0]), "utf8");
  const meshDir = xml.match(/<compiler\b[^>]*\bmeshdir="([^"]+)"/)?.[1] || "";
  const meshPrefix = meshDir === "." ? "" : meshDir;
  const meshFiles = [...xml.matchAll(/<mesh\b[^>]*\bfile="([^"]+)"[^>]*\/?>/g)].map((match) => ({
    name: match[0].match(/\bname="([^"]+)"/)?.[1] ?? match[1].replace(/\.[^.]+$/, ""),
    file: match[1],
  }));
  if (!meshFiles.length) return null;

  const meshes = [];
  let sourceTriangles = 0;
  let triangles = 0;
  let unique = 0;
  let worstError = 0;
  for (const { name, file } of meshFiles) {
    const originalPath = join(directory, meshPrefix, file);
    const visualPath = raw ? originalPath : join(directory, "visual", file);
    const sourcePath = existsSync(visualPath) ? visualPath : originalPath;
    const bytes = new Uint8Array(await readFile(sourcePath));
    const { count, positions } = readStl(bytes);
    const indexed = indexMesh(positions, count);
    const render = sourcePath === visualPath
      ? { vertices: indexed.vertices, indices: indexed.indices, triangles: count, error: 0 }
      : simplifyForRender(indexed.vertices, indexed.indices, count);
    sourceTriangles += count;
    triangles += render.triangles;
    unique += render.vertices.length / 3;
    worstError = Math.max(worstError, render.error);
    meshes.push({ name, vertices: render.vertices, indices: render.indices });
  }
  return {
    meshes, triangles, unique, sourceTriangles, worstError,
    sourceFiles: meshFiles.map(({ file }) => {
      const visualPath = raw ? join(directory, meshPrefix, file) : join(directory, "visual", file);
      return existsSync(visualPath) ? visualPath : join(directory, meshPrefix, file);
    }),
  };
}

for (const entry of await readdir(join(root, "public/robot"), { withFileTypes: true })) {
  if (!entry.isDirectory() || (only && entry.name !== only)) continue;
  const directory = join(root, "public/robot", entry.name);
  const packed = await packRobot(directory);
  if (!packed) continue;

  const target = join(directory, "meshes.bin");
  let existing = null;
  try { existing = await stat(target); } catch { /* 首次生成 */ }
  if (!force && existing && existing.mtimeMs >= await newest(packed.sourceFiles)) {
    console.log(`[meshes] ${entry.name}: 已是最新，跳过`);
    continue;
  }

  const sourceBytes = (await Promise.all(packed.sourceFiles.map(async (path) => (await stat(path)).size))).reduce((sum, size) => sum + size, 0);
  const bytes = await packMeshes(packed.meshes);
  await writeFile(target, bytes);
  const compressed = gzipSync(bytes, { level: 9 });
  await writeFile(`${target}.gz`, compressed);
  console.log(
    `[meshes] ${entry.name}: ${packed.meshes.length} 个网格，${packed.sourceTriangles} -> ${packed.triangles} 三角形`
    + `（${((packed.triangles / packed.sourceTriangles) * 100).toFixed(1)}%，最大几何偏差 ${(packed.worstError * 1000).toFixed(2)} mm）`
    + ` / ${packed.unique} 顶点（复用 ${(packed.triangles * 3 / packed.unique).toFixed(1)}x），`
    + `STL ${(sourceBytes / 1048576).toFixed(2)} MB -> bin ${(bytes.length / 1048576).toFixed(2)} MB，gz ${(compressed.length / 1048576).toFixed(2)} MB`,
  );
}
