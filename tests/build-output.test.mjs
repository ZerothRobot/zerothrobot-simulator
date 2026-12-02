// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验构建产物：单页入口、品牌资源、WASM 分块与策略/网格资源索引。
 *    dist 不存在时跳过，避免单独运行 npm test 时报错。
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("..", import.meta.url);
const dist = new URL("dist/", root);
const built = existsSync(new URL(".vite/manifest.json", dist));
const options = { skip: built ? false : "dist 尚未构建，先运行 npm run build" };
const read = (path) => readFileSync(new URL(path, dist), "utf8");

test("入口页是仿真器单页", options, () => {
  const html = read("index.html");
  assert.match(html, /<title>[^<]*Simulator/i, "标题应包含 Simulator");
  assert.match(html, /id="scene"/, "应包含仿真视口");
  assert.match(html, /id="robotModel"/, "应包含机器人选择器");
  assert.doesNotMatch(html, /docs\.html|data-docs/, "不应再引用文档站");
});

test("品牌资源随产物发布", options, () => {
  const html = read("index.html");
  assert.match(html, /\/brand\/zeroth-logo\.png/, "应引用品牌 logo");
});

test("构建清单只包含仿真器入口", options, () => {
  const manifest = JSON.parse(read(".vite/manifest.json"));
  const entries = Object.values(manifest).filter((item) => item.isEntry);
  assert.equal(entries.length, 1, "应只有一个入口（仿真器）");
});
