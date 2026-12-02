// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验 Hugging Face Space 的 Simulator 专用构建入口与资源清单。
 *    dist-space 不存在时跳过，允许单独运行 npm test。
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("..", import.meta.url);
const output = new URL("dist-space/", root);
const built = existsSync(new URL("index.html", output));
const options = { skip: built ? false : "Space 产物尚未构建，先运行 npm run build:space" };
const exists = (path) => existsSync(new URL(path, output));
const read = (path) => readFileSync(new URL(path, output), "utf8");

test("Space 产物以 Simulator 为唯一页面入口", options, () => {
  assert.match(read("index.html"), /<title>Simulator<\/title>/);
  for (const path of ["website.html", "docs.html", "docs", "simulator/index.html", "playground/index.html", "404.html", "robots.txt"]) {
    assert.equal(exists(path), false, path);
  }
  assert.equal(exists("assets"), true);
  assert.equal(exists("robot/origo/origo.xml"), true);
  assert.equal(exists("robot/m1_edu/m1_edu.xml"), true);
  assert.equal(exists("robot/bridge/bridge.xml"), true);
  assert.equal(exists("policies/bridge/tracking/bridge-cuboi-int8.onnx.gz"), true);
  assert.equal(exists("policies/bridge/tracking/bridge-cuboi.onnx"), false);
  assert.equal(exists("policies/m1_edu/velocity/m1-edu-18dof.onnx"), false);
  assert.equal(exists("policies/m1_edu/velocity/m1-edu-18dof.onnx.gz"), true);
  assert.equal(exists("policies/origo/velocity/origo-amp.onnx"), false);
  assert.equal(exists("policies/origo/velocity/origo-amp.onnx.gz"), true);
  assert.equal(exists("policies/origo/tracking/origo-supermimic.onnx"), false);
  assert.equal(exists("policies/origo/tracking/origo-supermimic-int8.onnx.gz"), true);
  assert.equal(exists("motions/origo/tracking/origo-supermimic-samples.json.gz"), true);
  assert.equal(exists("wasm/mujoco.wasm.gz"), true);
  assert.equal(exists("wasm/ort-wasm-simd-threaded.wasm.gz"), true);
});

test("Space 产物带中文字体分片", options, () => {
  const directory = new URL("fonts/sarasa/", output);
  assert.equal(exists("fonts/sarasa"), true);
  const chunks = readdirSync(directory).filter((name) => name.endsWith(".woff2"));
  assert.ok(chunks.length > 0, "缺中文字体分片");
});

test("Space 产物带足球场贴图", options, () => {
  for (const path of ["textures/soccer/pitch.png", "textures/soccer/ball.png"]) {
    assert.equal(exists(path), true, `缺 ${path}`);
  }
});

test("Space 产物带外观缩略图（否则卡片只剩三段色块）", options, () => {
  const manifest = JSON.parse(readFileSync(new URL("src/simulator/appearances.json", root), "utf8"));
  for (const skin of manifest.skins) {
    for (const robot of ["origo", "bridge", "m1Edu"]) {
      assert.equal(exists(`previews/${robot}/${skin.id}.png`), true, `缺 previews/${robot}/${skin.id}.png`);
    }
  }
});

test("Space 入口引用的打包资源均存在", options, () => {
  const html = read("index.html");
  const assets = [...html.matchAll(/(?:src|href)="\/(assets\/[^"?#]+)/g)].map((match) => match[1]);
  assert.ok(assets.length > 0);
  for (const asset of assets) assert.equal(exists(asset), true, asset);
  const assetDirs = readdirSync(output);
  assert.equal(assetDirs.includes("docs"), false);
  assert.equal(readdirSync(new URL("assets/", output)).some((file) => file.endsWith(".wasm")), false);
});
