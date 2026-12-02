// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验构建产物：多页面入口、静态文档、品牌元信息与 WASM 分块。
 *    dist 不存在时跳过，避免单独运行 npm test 时误报。
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("..", import.meta.url);
const dist = new URL("dist/", root);
const built = existsSync(new URL(".vite/manifest.json", dist));
const options = { skip: built ? false : "dist 尚未构建，先运行 npm run build" };
const read = (path) => readFileSync(new URL(path, dist), "utf8");

test("构建产物包含首页、文档页与 Simulator", options, () => {
  for (const path of ["index.html", "website.html", "docs.html", "simulator/index.html", "playground/index.html"]) {
    assert.equal(existsSync(new URL(path, dist)), true, path);
  }
  assert.match(read("index.html"), /<title>Simulator<\/title>/);
  assert.match(read("index.html"), /github\.com\/ZerothRobot/);
  assert.match(read("index.html"), /zeroth-logo\.png/);
  assert.match(read("index.html"), /simulator-[^" ]+\.js/);
  assert.equal(existsSync(new URL("fonts/OFL.txt", dist)), true);
  assert.equal(readdirSync(new URL("assets/", dist)).some((file) => /silkscreen-latin.*\.woff2/.test(file)), true);
  assert.match(read("website.html"), /og:title/);
  assert.match(read("website.html"), /favicon\.svg/);
  assert.match(read("docs.html"), /noindex/);
  assert.equal(existsSync(new URL("policies/origo/tracking/origo-supermimic.onnx", dist)), false);
  assert.equal(existsSync(new URL("policies/origo/tracking/origo-supermimic-int8.onnx", dist)), false);
  assert.equal(existsSync(new URL("policies/origo/tracking/origo-supermimic-int8.onnx.gz", dist)), true);
  assert.equal(existsSync(new URL("motions/origo/tracking/origo-supermimic-samples.json.gz", dist)), true);
});

test("Simulator 入口引用的构建资源均已打包", options, () => {
  const html = read("index.html");
  const assets = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+)"/g)].map((match) => match[1]);
  assert.ok(assets.length > 0);
  for (const asset of assets) assert.equal(existsSync(new URL(`assets/${asset}`, dist)), true, asset);
});

test("文档静态页覆盖中英文文章", options, () => {
  for (const language of ["zh", "en"]) {
    const page = new URL(`docs/${language}/overview/index.html`, dist);
    assert.equal(existsSync(page), true, page.pathname);
    const html = readFileSync(page, "utf8");
    assert.match(html, /<html lang=/);
    assert.match(html, /rel="canonical"/);
    assert.match(html, /hreflang="en"/);
  }
});

test("Simulator 不再输出 jsep 与原始 WASM", options, () => {
  const assets = readdirSync(new URL("assets/", dist));
  assert.equal(assets.some((file) => file.includes("jsep")), false);
  assert.equal(assets.some((file) => /^(mujoco|ort-wasm).*\.wasm$/.test(file)), false);
});
