// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    把机器人 MJCF 引用的 STL 网格打包成单个索引化二进制，供浏览器渲染使用。
 *
 * 为什么这么做：
 *    二进制 STL 是"三角形汤"，每个三角形固定 50 字节（12 法线 + 36 三顶点 + 2 属性），
 *    相邻三角形共用的顶点被反复记录（实测复用率 6~8 倍），其中的法线也可以丢弃——
 *    渲染端用 flatShading 从屏幕空间导数重算。因此转成「顶点表 + 索引表 + 丢法线」后，
 *    顶点坐标仍取原值（float32 无损），体积却大幅下降。
 *
 * 输出：public/robot/<robot>/meshes.bin 与同名 .gz
 *
 * 用法：
 *    node scripts/pack-meshes.mjs
 *    node scripts/pack-meshes.mjs --force
 */

import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { indexMesh, packMeshes, readStl } from "./mesh-pack-core.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const force = process.argv.includes("--force");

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
  let triangles = 0;
  let unique = 0;
  for (const { name, file } of meshFiles) {
    const bytes = new Uint8Array(await readFile(join(directory, meshPrefix, file)));
    const { count, positions } = readStl(bytes);
    const indexed = indexMesh(positions, count);
    triangles += count;
    unique += indexed.unique;
    meshes.push({ name, vertices: indexed.vertices, indices: indexed.indices });
  }
  return { meshes, triangles, unique, sourceFiles: meshFiles.map(({ file }) => join(directory, meshPrefix, file)) };
}

for (const entry of await readdir(join(root, "public/robot"), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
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
    `[meshes] ${entry.name}: ${packed.meshes.length} 个网格，${packed.triangles} 三角形 / ${packed.unique} 顶点（复用 ${(packed.triangles * 3 / packed.unique).toFixed(1)}x），`
    + `STL ${(sourceBytes / 1048576).toFixed(2)} MB -> bin ${(bytes.length / 1048576).toFixed(2)} MB，gz ${(compressed.length / 1048576).toFixed(2)} MB`,
  );
}
