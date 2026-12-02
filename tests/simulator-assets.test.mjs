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
  "src/simulator/assets/silkscreen-latin.woff2",
  "simulator/index.html",
  "playground/index.html",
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

test("仿真器提供手柄状态、同场景动作 HUD 与动画导出控件", () => {
  const html = readFileSync(new URL("simulator/index.html", root), "utf8");
  const main = readFileSync(new URL("src/simulator/main.js", root), "utf8");
  const controls = readFileSync(new URL("src/simulator/user-controls.js", root), "utf8");
  assert.match(html, /id="motionHud"/);
  assert.match(html, /id="recordMotion"/);
  assert.match(html, /id="exportMotion"/);
  assert.match(controls, /getGamepads/);
  assert.match(controls, /gamepaddisconnected/);
  assert.match(main, /origo\.animation\.v1/);
});


test("Simulator 提供任意地形可用的双击目标控制", () => {
  const html = readFileSync(new URL("simulator/index.html", root), "utf8");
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


test("首次访问引导说明自动行走和手动接管", () => {
  const html = readFileSync(new URL("simulator/index.html", root), "utf8");
  const onboarding = readFileSync(new URL("src/simulator/onboarding.js", root), "utf8");
  assert.match(html, /快速上手 · 01 \/ 05/);
  assert.match(html, /guide-progress[^]*?<i><\/i><i><\/i><i><\/i><i><\/i><i><\/i>/);
  assert.match(onboarding, /双击地面让它自己走/);
  assert.match(onboarding, /触屏长按约半秒/);
  assert.match(onboarding, /轨迹|参考片段|行走、舞蹈/);
  assert.match(onboarding, /按 Escape 可取消目标/);
  assert.match(onboarding, /任何操作都会取消自动行走并立即接管/);
});
