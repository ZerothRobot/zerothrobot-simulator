// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    为 MJCF 里"仍被碰撞 geom 引用的网格"生成低面数物理副本，写到 public/robot/<robot>/physics/。
 *
 * 为什么这么做：
 *    MuJoCo 编译模型时要为每个网格资产建顶点/法线/凸包/BVH/接触图，代价与面数成正比。
 *    origo_rl_jax 系列的碰撞网格是 22 个全分辨率 STL（71.6 MB / 150 万面），
 *    实测编译期 WASM 堆峰值 ~1.55 GB，已经贴到 wasm32 的 2 GB 上限，浏览器里再叠加一点开销
 *    就抛 "engine error: Could not allocate memory"（std::bad_alloc）。
 *    这些网格只提供碰撞形状：质量/惯量来自每个 body 显式写的 <inertial>，mesh geom 一律 density="0"。
 *    所以物理侧用低面数副本、渲染侧继续用全分辨率网格包（meshes.bin），两边互不影响。
 *    做法与 scripts/simplify-m1-edu-meshes.py 同源（降面控制 MuJoCo 内存），
 *    区别是这里不覆盖原文件——渲染质量不能为物理内存让步。
 *
 * 简化口径：
 *    - 面数 > MIN_TRIANGLES 的网格用 meshoptimizer 做二次误差简化：目标 TARGET_TRIANGLES 面，
 *      几何偏差不超过 MAX_ERROR_METERS（按包围盒对角线折算成 meshopt 的相对误差）。
 *      保留凹面与平面——凸包替换会抹掉凹面，实测会让接触行为改变。
 *    - 面数不超过阈值的网格（脚掌等小件）原样复制，接触面逐位不变。
 *    physics/ 因此是自包含的完整物理网格集：运行时不会为它发出任何 404 探测。
 *
 * 输出：public/robot/<robot>/physics/<原文件名>（.gz 由 scripts/compress-assets.mjs 生成）
 *
 * 用法：
 *    node scripts/pack-physics-meshes.mjs
 *    node scripts/pack-physics-meshes.mjs --force
 */

import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MeshoptSimplifier } from "meshoptimizer";

import { indexMesh, readStl } from "./mesh-pack-core.mjs";
import { stripVisualMeshes } from "../src/simulator/physics-xml.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const force = process.argv.includes("--force");
const MIN_TRIANGLES = 20000;
const TARGET_TRIANGLES = 4000;
const MAX_ERROR_METERS = 0.001;
const mb = (bytes) => (bytes / 1048576).toFixed(2);

await MeshoptSimplifier.ready;

async function mtime(path) {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return null;
  }
}

async function readMeshBytes(path) {
  if (existsSync(path)) return new Uint8Array(await readFile(path));
  if (existsSync(`${path}.gz`)) return new Uint8Array(gunzipSync(await readFile(`${path}.gz`)));
  throw new Error(`缺少网格文件：${path}`);
}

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

/** 按索引表把顶点写成二进制 STL（三角形汤）。 */
function writeStl(vertices, indices) {
  const triangles = indices.length / 3;
  const buffer = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(buffer);
  // 头部不能以 "solid" 开头，否则会被当成 ASCII STL。
  view.setUint32(80, triangles, true);
  for (let t = 0; t < triangles; t += 1) {
    const offset = 84 + t * 50;
    const a = indices[t * 3] * 3;
    const b = indices[t * 3 + 1] * 3;
    const c = indices[t * 3 + 2] * 3;
    const ux = vertices[b] - vertices[a];
    const uy = vertices[b + 1] - vertices[a + 1];
    const uz = vertices[b + 2] - vertices[a + 2];
    const vx = vertices[c] - vertices[a];
    const vy = vertices[c + 1] - vertices[a + 1];
    const vz = vertices[c + 2] - vertices[a + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    view.setFloat32(offset, nx / length, true);
    view.setFloat32(offset + 4, ny / length, true);
    view.setFloat32(offset + 8, nz / length, true);
    [a, b, c].forEach((vertex, corner) => {
      for (let axis = 0; axis < 3; axis += 1) view.setFloat32(offset + 12 + corner * 12 + axis * 4, vertices[vertex + axis], true);
    });
    view.setUint16(offset + 48, 0, true);
  }
  return new Uint8Array(buffer);
}

async function packRobot(directory, name) {
  const files = (await readdir(directory)).filter((entry) => /\.xml$/i.test(entry));
  if (files.length !== 1) throw new Error(`${directory} 下应恰有一个 MJCF，实际 ${files.length} 个`);
  const xmlPath = join(directory, files[0]);
  const xml = await readFile(xmlPath, "utf8");
  const physics = stripVisualMeshes(xml);
  if (!physics.physicsMeshFiles.length) return null;

  const meshDir = xml.match(/<compiler\b[^>]*\bmeshdir="([^"]+)"/)?.[1] || "";
  const meshPrefix = meshDir === "." || !meshDir ? "" : `${meshDir}/`;
  const physicsDirectory = join(directory, "physics");
  const xmlTime = await mtime(xmlPath);
  const expected = new Set();
  let written = 0;
  let skipped = 0;
  let sourceTriangles = 0;
  let sourceBytes = 0;
  let outputTriangles = 0;
  let outputBytes = 0;
  let worstError = 0;

  for (const file of physics.physicsMeshFiles) {
    const sourcePath = join(directory, meshPrefix, file);
    const bytes = await readMeshBytes(sourcePath);
    const { count, positions } = readStl(bytes);
    sourceTriangles += count;
    sourceBytes += bytes.length;

    const targetPath = join(physicsDirectory, file);
    expected.add(file);
    const sourceTime = await mtime(sourcePath) ?? await mtime(`${sourcePath}.gz`);
    const targetTime = await mtime(targetPath);
    if (!force && targetTime !== null && sourceTime !== null && xmlTime !== null && targetTime >= Math.max(sourceTime, xmlTime)) {
      skipped += 1;
      outputTriangles += readStl(await readMeshBytes(targetPath)).count;
      outputBytes += (await stat(targetPath)).size;
      continue;
    }

    await mkdir(physicsDirectory, { recursive: true });
    if (count <= MIN_TRIANGLES) {
      // 小件原样复制：接触面逐位不变，physics/ 保持自包含。
      await writeFile(targetPath, bytes);
      written += 1;
      outputTriangles += count;
      outputBytes += bytes.length;
      continue;
    }

    const { vertices, indices } = indexMesh(positions, count);
    const extent = extentOf(vertices);
    const [simplified, error] = MeshoptSimplifier.simplify(
      indices, vertices, 3, Math.min(indices.length, TARGET_TRIANGLES * 3), MAX_ERROR_METERS / extent, [],
    );
    if (!simplified.length) throw new Error(`${name}: ${file} 简化后没有三角形`);
    const stl = writeStl(vertices, simplified);
    await writeFile(targetPath, stl);
    written += 1;
    outputTriangles += simplified.length / 3;
    outputBytes += stl.length;
    worstError = Math.max(worstError, error * extent);
  }

  // 清掉不再需要的历史产物（例如网格面数降到阈值以下、场景换过网格）。
  if (existsSync(physicsDirectory)) {
    for (const entry of await readdir(physicsDirectory)) {
      if (!expected.has(entry)) await rm(join(physicsDirectory, entry), { force: true });
    }
  }

  return {
    name, meshes: physics.physicsMeshFiles.length, written, skipped,
    sourceTriangles, sourceBytes, outputTriangles, outputBytes, worstError,
  };
}

let totalWritten = 0;
for (const entry of await readdir(join(root, "public/robot"), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const result = await packRobot(join(root, "public/robot", entry.name), entry.name);
  if (!result) continue;
  totalWritten += result.written;
  console.log(
    `[physics] ${result.name}: ${result.meshes} 个碰撞网格（本次重算 ${result.written}，跳过 ${result.skipped}），`
    + `面数 ${result.sourceTriangles} -> ${result.outputTriangles}，`
    + `体积 ${mb(result.sourceBytes)} MB -> ${mb(result.outputBytes)} MB`
    + (result.worstError > 0 ? `，最大几何偏差 ${(result.worstError * 1000).toFixed(2)} mm` : ""),
  );
}
console.log(`[physics] ${totalWritten} file(s) written.`);
