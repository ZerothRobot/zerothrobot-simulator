// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    将完整站点构建中的 Simulator 入口放置于 dist 根目录，并保留官网首页副本。
 *    Hugging Face Space 使用单独的 dist-space 构建，不依赖本脚本。
 *
 * 用法：
 *    node scripts/select-simulator-entry.mjs
 */

import { copyFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(dirname(fileURLToPath(import.meta.url))), "dist");
await copyFile(join(dist, "index.html"), join(dist, "website.html"));
await copyFile(join(dist, "simulator/index.html"), join(dist, "index.html"));
console.log("[build] full-site dist root set to Simulator; website saved as /website.html.");
