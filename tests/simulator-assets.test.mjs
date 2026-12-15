// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验 Simulator、品牌与压缩资源存在且可读。
 *    压缩文件由 npm run assets:compress 生成，pretest 会先执行该脚本。
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import test from "node:test";
import { stripVisualMeshes } from "../src/simulator/physics-xml.js";
import { policies, robots } from "../src/simulator/config.js";

const root = new URL("..", import.meta.url);
const required = [
  "public/robot/origo/origo.xml",
  "public/robot/m1_edu/m1_edu.xml",
  "public/robot/bridge/bridge.xml",
  "public/robot/bridge/base_link.STL",
  "public/policies/bridge/tracking/bridge-cuboi.onnx",
  "public/policies/bridge/tracking/bridge-cuboi.onnx.json",
  "public/robot/m1_edu/base_link.STL",
  "public/policies/m1_edu/velocity/m1-edu-18dof.onnx",
  "public/policies/m1_edu/velocity/m1-edu-18dof.onnx.json",
  "public/robot/origo/base_link.STL",
  "public/policies/origo/tracking/origo-supermimic.onnx",
  "public/policies/origo/tracking/origo-supermimic.onnx.json",
  "public/motions/origo/tracking/origo-supermimic-samples.json.gz",
  "public/policies/origo/velocity/origo-amp.onnx",
  "public/brand/zeroth-logo.png",
  "public/brand/origo-og.png",
  "public/favicon.svg",
  "public/robots.txt",
  "public/404.html",
  "public/fonts/OFL.txt",
  "public/fonts/doto/doto-latin-variable.woff2",
  "public/fonts/fusion-pixel/fusion-pixel-12px-zh_hans.woff2",
  "public/fonts/fusion-pixel/fusion-pixel-12px-mono-zh_hans.woff2",
  "public/fonts/fusion-pixel/fusion-pixel-10px-zh_hans.woff2",
  "public/fonts/noto-sans-sc/noto-sans-sc-regular.woff2",
  "src/simulator/assets/silkscreen-latin.woff2",
  "index.html",
  "src/simulator/main.js",
  "src/simulator/camera-follow.js",
  "src/simulator/onboarding.js",
  "src/simulator/walk-target.js",
];
const compressed = [
  ["public/robot/origo/base_link.STL", "public/robot/origo/base_link.STL.gz"],
  ["public/robot/m1_edu/base_link.STL", "public/robot/m1_edu/base_link.STL.gz"],
  ["public/robot/origo/link_4.STL", "public/robot/origo/link_4.STL.gz"],
  ["public/policies/origo/tracking/origo-supermimic.onnx", "public/policies/origo/tracking/origo-supermimic.onnx.gz"],
  ["public/policies/origo/velocity/origo-rl-jax-flat-v22-drC-tilt3-ar008-lift030-0009.bin", "public/policies/origo/velocity/origo-rl-jax-flat-v22-drC-tilt3-ar008-lift030-0009.bin.gz"],
  ["node_modules/@mujoco/mujoco/mujoco.wasm", "public/wasm/mujoco.wasm.gz"],
  ["node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", "public/wasm/ort-wasm-simd-threaded.wasm.gz"],
];

const size = (path) => statSync(new URL(path, root)).size;

test("Simulator 与品牌资源存在且非空", () => {
  for (const relativePath of required) {
    const path = new URL(relativePath, root);
    assert.equal(existsSync(path), true, relativePath);
    assert.ok(statSync(path).size > 0, relativePath);
  }
});

test("压缩资源存在且小于原始文件", () => {
  for (const [source, target] of compressed) {
    assert.equal(existsSync(new URL(target, root)), true, target);
    assert.ok(size(target) > 0, target);
    assert.ok(size(target) < size(source), target);
  }
});

test("Origo MJCF 网格目录与已发布 STL 路径一致", () => {
  const xml = readFileSync(new URL("public/robot/origo/origo.xml", root), "utf8");
  const meshDirectory = xml.match(/<compiler\b[^>]*\bmeshdir="([^"]+)"/)?.[1];
  assert.equal(meshDirectory, ".");
  for (const [, file] of xml.matchAll(/<mesh\b[^>]*\bfile="([^"]+)"/g)) {
    assert.equal(existsSync(new URL(`public/robot/origo/${file}`, root)), true, file);
  }
});


test("M1-EDU MJCF 引用的网格和 18 个执行器均已发布", () => {
  const xml = readFileSync(new URL("public/robot/m1_edu/m1_edu.xml", root), "utf8");
  assert.match(xml, /<freejoint name="root"/);
  assert.equal([...xml.matchAll(/<motor\b/g)].length, 18);
  for (const [, file] of xml.matchAll(/<mesh\b[^>]*\bfile="([^"]+)"/g)) {
    assert.equal(existsSync(new URL(`public/robot/m1_edu/${file}`, root)), true, file);
  }
});

test("Bridge MJCF、Cuboi 策略维度和任务摘要匹配", () => {
  const xml = readFileSync(new URL("public/robot/bridge/bridge.xml", root), "utf8");
  const metadata = JSON.parse(readFileSync(new URL("public/policies/bridge/tracking/bridge-cuboi.onnx.json", root), "utf8"));
  assert.match(xml, /<freejoint name="floating_base"/);
  assert.equal([...xml.matchAll(/<motor\b[^>]*name=/g)].length, 21);
  assert.deepEqual(metadata.input.shape, [1, 690]);
  assert.deepEqual(metadata.goal.shape, [1, 520]);
  assert.deepEqual(metadata.output.shape, [1, 21]);
  assert.equal(metadata.task_type, "tracking");
});

test("M1-EDU ONNX 维度、任务和来源摘要匹配", () => {
  const model = readFileSync(new URL("public/policies/m1_edu/velocity/m1-edu-18dof.onnx", root));
  const metadata = JSON.parse(readFileSync(new URL("public/policies/m1_edu/velocity/m1-edu-18dof.onnx.json", root), "utf8"));
  assert.equal(createHash("sha256").update(model).digest("hex"), metadata.sha256);
  assert.deepEqual(metadata.input.shape, [1, 235]);
  assert.deepEqual(metadata.output.shape, [1, 18]);
  assert.equal(metadata.task_type, "velocity");
  assert.equal(metadata.observation_frame * metadata.observation_history, metadata.input.shape[1]);
});

test("SuperMimic 网页策略与 baseline 检查点一致", () => {
  const model = readFileSync(new URL("public/policies/origo/tracking/origo-supermimic.onnx", root));
  const metadata = JSON.parse(readFileSync(new URL("public/policies/origo/tracking/origo-supermimic.onnx.json", root), "utf8"));
  assert.equal(createHash("sha256").update(model).digest("hex"), metadata.onnx_sha256);
  assert.equal(metadata.checkpoint_iteration, 94000);
});

test("仿真器提供手柄状态与同场景动作 HUD", () => {
  const html = readFileSync(new URL("index.html", root), "utf8");
  const main = readFileSync(new URL("src/simulator/main.js", root), "utf8");
  const controls = readFileSync(new URL("src/simulator/user-controls.js", root), "utf8");
  assert.match(html, /id="motionHud"/);
  assert.match(controls, /getGamepads/);
  assert.match(controls, /gamepaddisconnected/);
});


test("Simulator 提供任意地形可用的双击目标控制", () => {
  const html = readFileSync(new URL("index.html", root), "utf8");
  const main = readFileSync(new URL("src/simulator/main.js", root), "utf8");
  const userControls = readFileSync(new URL("src/simulator/user-controls.js", root), "utf8");
  const walkTarget = readFileSync(new URL("src/simulator/walk-target.js", root), "utf8");
  assert.match(main, /canvas\.addEventListener\("dblclick", userControls\.setWalkTarget\)/);
  assert.match(userControls, /supportsPointNavigation\(getContext\(\)\.activePolicy\)/);
  assert.match(userControls, /intersectPlane\(groundPlane/);
  assert.match(userControls, /walkTargetMarker\.visible = true/);
  assert.match(userControls, /hasManualWalkInput\(\)/);
  assert.match(walkTarget, /export function walkingCommand/);
  assert.equal((html.match(/class="virtual-joystick joystick-/g) || []).length, 2);
});


test("首次访问引导是任务式的：五步 + 做对了自动翻页 + 触屏文案", () => {
  const html = readFileSync(new URL("index.html", root), "utf8");
  const onboarding = readFileSync(new URL("src/simulator/onboarding.js", root), "utf8");
  const demo = readFileSync(new URL("src/simulator/demo.js", root), "utf8");
  assert.match(html, /guide-progress[^]*?<i><\/i><i><\/i><i><\/i><i><\/i><i><\/i>/);
  assert.match(html, /id="guideSpot"/);
  assert.match(html, /id="guideStart"/);
  assert.match(html, /id="guideDemo"/);
  assert.match(html, /id="demoBar"/);
  // 五步：调整视角 / 指定落点 / 手动接管 / 切换球衣 / 带球射门
  for (const key of ["camera", "walk", "control", "skin", "goal"]) {
    assert.match(onboarding, new RegExp(`key: "${key}"`));
  }
  assert.match(onboarding, /双击地面/);
  assert.match(onboarding, /长按地面半秒/);
  assert.match(onboarding, /按 Esc 取消/);
  assert.match(onboarding, /推动摇杆即切入手动接管/);
  // 做对了自动翻页，而不是让人自己点"下一步"
  assert.match(onboarding, /const complete = /);
  // 自主演示：任何输入都立刻把控制权还回去
  assert.match(demo, /addEventListener\("pointerdown", interrupt, true\)/);
  assert.match(demo, /stop\("input"\)/);
});

test("物理网格副本覆盖全部碰撞网格且明显更小", () => {
  const scenes = new Set([
    ...Object.values(robots).map((robot) => robot.scene),
    ...Object.values(policies).map((policy) => policy.scene).filter(Boolean),
  ]);
  for (const scene of scenes) {
    const xml = readFileSync(new URL(`public/${scene}`, root), "utf8");
    const directory = scene.slice(0, scene.lastIndexOf("/") + 1);
    const meshDirectory = xml.match(/<compiler\b[^>]*\bmeshdir="([^"]+)"/)?.[1] || "";
    const prefix = meshDirectory === "." || !meshDirectory ? "" : `${meshDirectory}/`;
    const files = stripVisualMeshes(xml).physicsMeshFiles;
    if (!files.length) continue;
    let original = 0;
    let copy = 0;
    for (const file of files) {
      const copyPath = new URL(`public/${directory}physics/${file}`, root);
      const copyCompressed = new URL(`public/${directory}physics/${file}.gz`, root);
      assert.ok(existsSync(copyPath) || existsSync(copyCompressed), `${directory}physics/${file}`);
      original += size(`public/${directory}${prefix}${file}`);
      copy += existsSync(copyPath) ? size(`public/${directory}physics/${file}`) : size(`public/${directory}physics/${file}.gz`);
    }
    // 副本承担着把 MuJoCo 编译期 WASM 堆压在 wasm32 2 GB 上限之下的职责
    // （实测 origo_rl_jax_v22：1.55 GB -> 0.26 GB），所以大体量的场景必须真的小；
    // 小体量场景的网格全部低于简化阈值，副本是原样复制，只要不更大即可。
    // origo_rl_jax_old 的源网格是上游自带的精简版（23.8 MB，22 个里 16 个低于 2 万面的简化阈值），
    // 1 mm 误差上限下副本是 7.7 MB / 15.4 万面，与其它机器人的物理副本（7.5 MB）同一量级，比例放宽到 0.35。
    const ratioLimit = scene.includes("origo_rl_jax_old") ? 0.35 : 0.25;
    assert.ok(copy <= original, `${directory}physics 体积 ${copy} 不应超过原始 ${original}`);
    if (original > 10 * 1024 * 1024) {
      assert.ok(copy < original * ratioLimit, `${directory}physics 体积 ${copy} 相对原始 ${original}`);
    }
  }
});
