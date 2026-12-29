// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    删除构建产物中运行时不会请求的文件。
 *    - 原始 WASM：运行时从 /wasm/*.wasm.gz 解压后以 Blob URL 加载。
 *    - 任何已有同名 .gz 的资源：运行时 fetchBinary 优先取 .gz
 *      （渲染网格包、碰撞网格、策略图、RL-JAX 权重、动作片段）。
 *    - 没有任何策略引用的模型（fp32 原版，线上跑的是 int8）与 robot 目录下的孤儿清单：
 *      Space 产物本来就不带它们（scripts/finalize-space-build.mjs 只搬被引用的资源），
 *      dist 按同一口径剪掉，省下 86.6 MiB + 0.7 MB。
 *
 * 用法：
 *    node scripts/prune-build.mjs
 */

import { readdir, stat, unlink } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { policies } from "../src/simulator/config.js";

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

// 已有同名 .gz 的原件运行时不会请求，逐个删掉。
async function pruneCompressed(directory) {
  let removed = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      removed += await pruneCompressed(path);
      continue;
    }
    if (entry.name.endsWith(".gz")) continue;
    try {
      await stat(`${path}.gz`);
      if (await removeIfPresent(path)) removed += 1;
    } catch {
      // 没有压缩副本，保留原件。
    }
  }
  return removed;
}

// 运行时可能请求的策略资源（与 Space 产物的搬运口径一致）。
const referenced = new Set(policies.bridgeWalk.recoveryFiles);
for (const policy of Object.values(policies)) {
  for (const key of ["file", "jsManifest", "jsWeights", "motionFile"]) {
    if (policy[key]) referenced.add(policy[key].replace(/^\/+/, ""));
  }
  for (const motion of policy.motions ?? []) {
    if (motion.file) referenced.add(motion.file.replace(/^\/+/, ""));
  }
}

// 没有任何策略引用的模型文件（含 .gz）：fp32 原版只留在 public 里备查，不进产物。
async function pruneUnreferencedPolicies(directory, prefix = "policies") {
  let removed = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const relativePath = posix.join(prefix, entry.name);
    if (entry.isDirectory()) {
      removed += await pruneUnreferencedPolicies(path, relativePath);
      continue;
    }
    if (!/\.(onnx|bin)(\.gz)?$/i.test(entry.name)) continue;
    if (referenced.has(relativePath.replace(/\.gz$/i, ""))) continue;
    if (await removeIfPresent(path)) removed += 1;
  }
  return removed;
}

// robot 目录下的孤儿清单：运行时只请求 scene.xml / meshes.bin / physics/*.STL，
// origo_rl_jax/assets.json（0.70 MB）全仓零引用。
async function pruneOrphanRobotFiles(directory) {
  let removed = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      removed += await pruneOrphanRobotFiles(path);
      continue;
    }
    if (!/^assets\.json(\.gz)?$/i.test(entry.name)) continue;
    if (await removeIfPresent(path)) removed += 1;
  }
  return removed;
}

const robots = await pruneCompressed(join(root, "dist/robot"));
const policiesRemoved = await pruneCompressed(join(root, "dist/policies"));
const unreferenced = await pruneUnreferencedPolicies(join(root, "dist/policies"));
const orphans = await pruneOrphanRobotFiles(join(root, "dist/robot"));
console.log(`[build] removed ${removed} unused raw WASM asset(s), ${robots} uncompressed robot asset(s), ${policiesRemoved} uncompressed policy file(s), ${unreferenced} unreferenced policy model(s) and ${orphans} orphan robot manifest(s).`);
