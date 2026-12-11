// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    为 STL 网格和 WASM 运行时生成 gzip 压缩副本。
 *    浏览器通过 DecompressionStream 解压，减少首屏传输体积。
 *
 * 用法：
 *    node scripts/compress-assets.mjs
 *    node scripts/compress-assets.mjs --force
 */

import { readdir, readFile, mkdir, stat, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const force = process.argv.includes("--force");

async function exists(path) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

async function compress(source, target) {
  const sourceStat = await exists(source);
  if (!sourceStat) throw new Error(`Missing asset: ${source}`);
  const targetStat = await exists(target);
  if (!force && targetStat && targetStat.mtimeMs >= sourceStat.mtimeMs) return false;
  const bytes = await readFile(source);
  const compressed = gzipSync(bytes, { level: 9 });
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, compressed);
  const ratio = ((1 - compressed.length / bytes.length) * 100).toFixed(1);
  console.log(`[assets] ${source.replace(`${root}/`, "")} -> ${target.replace(`${root}/`, "")} (${ratio}% smaller)`);
  return true;
}

async function meshTasks(directory) {
  const tasks = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) tasks.push(...await meshTasks(path));
    else if (/\.(stl|obj)$/i.test(entry.name)) tasks.push([path, `${path}.gz`]);
  }
  return tasks;
}

async function policyTasks(directory) {
  const tasks = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) tasks.push(...await policyTasks(path));
    // 策略图统一预压缩：大模型（30 MB 级）gzip 只能省 7%，但仍是净收益，
    // 且 fetchBinary 会优先取 .gz；小模型压缩率更高。
    // RL-JAX 权重（.bin）是 bf16 舍入后按 float32 存储的，低 16 位全零，gzip 能省 55%。
    else if (/\.(onnx|bin)$/i.test(entry.name)) tasks.push([path, `${path}.gz`]);
  }
  return tasks;
}

const tasks = await meshTasks(join(root, "public/robot"));
tasks.push(...await policyTasks(join(root, "public/policies")));

tasks.push(
  [join(root, "node_modules/@mujoco/mujoco/mujoco.wasm"), join(root, "public/wasm/mujoco.wasm.gz")],
  [join(root, "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm"), join(root, "public/wasm/ort-wasm-simd-threaded.wasm.gz")],
);

let changed = 0;
for (const [source, target] of tasks) {
  if (await compress(source, target)) changed += 1;
}
console.log(`[assets] ${changed} file(s) compressed, ${tasks.length} task(s) checked.`);
