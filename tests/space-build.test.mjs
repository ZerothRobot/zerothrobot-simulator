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
  // 仓库已收敛为仿真器单页：这些站点文件不应再出现在产物中
  for (const path of ["website.html", "docs.html", "docs", "simulator", "playground", "dev"]) {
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

test("Space 产物带动态品牌资源与 Git LFS 规则", options, () => {
  assert.equal(exists("brand/zeroth-mark-cyan.png"), true, "缺运行时加载的青色公司 Logo");
  const attributes = read(".gitattributes");
  for (const pattern of ["*.onnx", "*.gz", "*.STL", "*.bin"]) {
    assert.ok(attributes.includes(`${pattern} filter=lfs`), `缺 ${pattern} 的 LFS 规则`);
  }
});

test("Space 产物带自托管字体（全部内联）", options, () => {
  // HF 的 pre-receive 钩子拒收非 LFS 的二进制文件：十一套字面都以 base64 内联进一份
  // fonts/fonts.css（见 scripts/finalize-space-build.mjs），产物里不再有 woff2 文件。
  const css = read("fonts/fonts.css");
  for (const family of ["Doto", "Google Sans Flex", "IBM Plex Mono", "Fusion Pixel 12px", "Fusion Pixel 12px Mono", "Fusion Pixel 10px", "Noto Sans SC"]) {
    assert.match(css, new RegExp(`font-family:\\s*"?${family}"?`), `缺 ${family}`);
  }
  assert.equal((css.match(/data:font\/woff2;base64,/g) || []).length, 11, "十一套字面都应内联 woff2");
  for (const weight of ["100 900", "400 900", "400 500", "400", "500", "600", "700 800"]) {
    assert.match(css, new RegExp(`font-weight:${weight}`), `缺字重 ${weight}`);
  }
  assert.equal(exists("fonts/doto/doto-latin-variable.woff2"), false, "woff2 本体不应留在产物里");
  assert.equal(exists("fonts/noto-sans-sc/fonts-cjk.css"), false, "旧的汉字字体 CSS 已改名");
  // 主 CSS 里的 @font-face 已被剥掉，页面只从 fonts/fonts.css 拿字体。
  const mainCss = readdirSync(new URL("assets/", output)).find((file) => file.endsWith(".css"));
  assert.doesNotMatch(read(`assets/${mainCss}`), /@font-face/, "主 CSS 不应再带字体声明");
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

test("启动预取标记稳定存在（防止注释文案漂移后静默跳过）", () => {
  // finalize-space-build 之前靠匹配内联脚本上方的一句注释找注入点，文案一改就静默跳过，
  // Space 的 __bootPackage 长期缺失。现在两边都锚在这个显式标记上。
  const html = readFileSync(new URL("index.html", root), "utf8");
  const finalize = readFileSync(new URL("scripts/finalize-space-build.mjs", root), "utf8");
  assert.match(html, /<!-- boot-prefetch-manifest/);
  assert.match(finalize, /boot-prefetch-manifest/);
  assert.doesNotMatch(finalize, /首屏先落定主题/);
});

test("Space 产物注入了启动预取清单", options, () => {
  const html = read("index.html");
  assert.match(html, /window\.__bootPackage = \{/);
  assert.match(html, /rel="preconnect" href="https:\/\/us\.aws\.cdn\.hf\.co"/);
  // 默认机型（m1Edu）的场景文件应出现在清单里，且 wasm 永远预取。
  assert.match(html, /"robot\/m1_edu\/m1_edu.xml"/);
  assert.match(html, /"wasm\/mujoco\.wasm\.gz"/);
});
