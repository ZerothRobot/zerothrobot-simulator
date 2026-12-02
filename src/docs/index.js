// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    通过 Vite 的 import.meta.glob 加载中英文 Markdown，并导出文档索引。
 *    解析与校验逻辑位于 loader.js，便于在 Node 测试和构建脚本中复用。
 */

import { createDocumentation } from "./loader.js";

const sourceFiles = import.meta.glob("./**/*.md", { query: "?raw", import: "default", eager: true });

export const { docs, order, groups, sources, anchors } = createDocumentation(Object.entries(sourceFiles));
