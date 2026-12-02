// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    删除 Vite 从依赖包带出的原始 WASM 文件。
 *    运行时会从 /wasm/*.wasm.gz 解压后以 Blob URL 加载，原始文件不参与请求。
 *
 * 用法：
 *    node scripts/prune-build.mjs
 */

import { readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const assets = join(root, "dist/assets");
const unused = /^(mujoco|ort-wasm).*\.wasm$/;

let removed = 0;
for (const file of await readdir(assets)) {
  if (!unused.test(file)) continue;
  await unlink(join(assets, file));
  removed += 1;
}
await unlink(join(root, "dist/policies/origo/tracking/origo-supermimic.onnx"));
console.log(`[build] removed ${removed} unused raw WASM asset(s) and the uncompressed SuperMimic policy.`);
