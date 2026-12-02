// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    删除构建产物中运行时不会请求的原始文件。
 *    - 原始 WASM：运行时从 /wasm/*.wasm.gz 解压后以 Blob URL 加载。
 *    - 未压缩 SuperMimic 策略：运行时不读取。
 *    - 未压缩网格包：运行时优先取 meshes.bin.gz。
 *
 * 用法：
 *    node scripts/prune-build.mjs
 */

import { readdir, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const assets = join(root, "dist/assets");
const unused = /^(mujoco|ort-wasm).*\.wasm$/;

async function removeIfPresent(path) {
  try {
    await unlink(path);
    return true;
  } catch {
    return false;
  }
}

let removed = 0;
for (const file of await readdir(assets)) {
  if (!unused.test(file)) continue;
  await unlink(join(assets, file));
  removed += 1;
}

let meshes = 0;
for (const entry of await readdir(join(root, "dist/robot"), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  if (await removeIfPresent(join(root, "dist/robot", entry.name, "meshes.bin"))) meshes += 1;
}

// 策略图：已生成同名 .gz 时删除未压缩原件（运行时 fetchBinary 优先取 .gz）。
async function prunePolicies(directory) {
  let removed = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) { removed += await prunePolicies(path); continue; }
    if (!entry.name.endsWith(".onnx")) continue;
    try {
      await stat(`${path}.gz`);
      if (await removeIfPresent(path)) removed += 1;
    } catch { /* 没有压缩副本，保留原件 */ }
  }
  return removed;
}
const policies = await prunePolicies(join(root, "dist/policies"));
console.log(
  `[build] removed ${removed} unused raw WASM asset(s), ${meshes} uncompressed mesh pack(s)`
  + ` and ${policies} uncompressed policy file(s).`,
);
