// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    验证 Mini3 四动作动作资产的解析、v1.1 契约的窗口偏移（+1..+10 / 0..+11）与末帧保持。
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  bridgeMotionFrame,
  bridgeMotionGoals,
  clampMotionFrame,
  parseBridgeMotion,
} from "../src/simulator/bridge-motion.js";

function makeMotion(frames = 4) {
  const jointPosition = [];
  const jointVelocity = [];
  const rootPosition = [];
  const rootOrientation = [];
  const rootLinearVelocity = [];
  for (let frame = 0; frame < frames; frame += 1) {
    for (let joint = 0; joint < 21; joint += 1) {
      jointPosition.push(frame * 100 + joint);
      jointVelocity.push(frame + joint / 100);
    }
    rootPosition.push(frame, frame * 2, 0.45);
    rootOrientation.push(1, frame / 10, 0, 0);
    rootLinearVelocity.push(frame, 0, 0);
  }
  return {
    version: 1, robot: "bridge", fps: 50, action: "unit", title: "单元测试",
    frames, jointPosition, jointVelocity, rootPosition, rootOrientation, rootLinearVelocity,
  };
}

test("解析动作资产并校验长度", () => {
  const motion = parseBridgeMotion(JSON.stringify(makeMotion(3)));
  assert.equal(motion.frames, 3);
  assert.equal(motion.id, "unit");
  assert.ok(motion.jointPosition instanceof Float32Array);

  const broken = makeMotion(3);
  broken.rootPosition.pop();
  assert.throws(() => parseBridgeMotion(broken), /rootPosition/);
  assert.throws(() => parseBridgeMotion({ ...makeMotion(3), robot: "origo" }), /版本|机器人/);
});

test("帧号按 boundary: clamp 保持在末帧", () => {
  const motion = parseBridgeMotion(makeMotion(4));
  assert.equal(clampMotionFrame(motion, -3), 0);
  assert.equal(clampMotionFrame(motion, 1), 1);
  assert.equal(clampMotionFrame(motion, 99), 3);
});

test("参考窗口取未来 +1..+10 帧，姿态窗口取 0..+11 帧", () => {
  const motion = parseBridgeMotion(makeMotion(20));
  const goals = bridgeMotionGoals(motion, 5);
  assert.equal(goals.ref_joint_position.length, 210);
  assert.equal(goals.ref_root_orientation.length, 48);
  // 关节位置窗口第 0 帧 = 参考第 6 帧（tick + 1）
  assert.equal(goals.ref_joint_position[0], 6 * 100);
  assert.equal(goals.ref_joint_position[21], 7 * 100);
  assert.equal(goals.ref_joint_position[9 * 21], 15 * 100);
  // 姿态窗口第 0 帧 = 参考第 5 帧（tick + 0），每帧 4 个分量：w 在 +0、x 在 +1
  assert.ok(Math.abs(goals.ref_root_orientation[1] - 0.5) < 1e-6);
  assert.ok(Math.abs(goals.ref_root_orientation[11 * 4 + 1] - 1.6) < 1e-6);
  // 线速度与根位置也是 +1 起
  assert.equal(goals.ref_root_position[0], 6);
  assert.equal(goals.ref_root_linear_velocity[0], 6);
});

test("接近末帧时所有窗口都钳到最后一帧", () => {
  const motion = parseBridgeMotion(makeMotion(8));
  const goals = bridgeMotionGoals(motion, 7);
  const lastJoint = 7 * 100;
  for (let frame = 0; frame < 10; frame += 1) {
    assert.equal(goals.ref_joint_position[frame * 21], lastJoint, `关节窗口第 ${frame} 帧`);
  }
  for (let frame = 0; frame < 12; frame += 1) {
    assert.ok(Math.abs(goals.ref_root_orientation[frame * 4 + 1] - 0.7) < 1e-6, `姿态窗口第 ${frame} 帧`);
  }
});

test("参考姿态取当前帧（给虚影用）", () => {
  const motion = parseBridgeMotion(makeMotion(10));
  const frame = bridgeMotionFrame(motion, 4);
  assert.equal(frame.jointPosition[0], 400);
  // Float32Array 存 float32，带容差比较
  [4, 8, 0.45].forEach((value, index) => assert.ok(Math.abs(frame.rootPosition[index] - value) < 1e-6));
  assert.ok(Math.abs(frame.seconds - 0.08) < 1e-9);
});

test("姿态归一化保持 xyzw 存储顺序，且首帧变单位四元数", async () => {
  const { normalizeMotionOrientation } = await import("../src/simulator/bridge-motion.js");
  const frames = 3;
  const rootOrientation = [];
  for (let frame = 0; frame < frames; frame += 1) {
    // 绕 z 轴 30° 的 xyzw：(x,y,z,w) = (0,0,sin15°,cos15°)
    rootOrientation.push(0, 0, Math.sin(Math.PI / 12), Math.cos(Math.PI / 12));
  }
  const motion = parseBridgeMotion({
    version: 1, robot: "bridge", fps: 50, action: "unit", title: "单元测试",
    frames,
    jointPosition: Array.from({ length: frames * 21 }, () => 0),
    jointVelocity: Array.from({ length: frames * 21 }, () => 0),
    rootPosition: Array.from({ length: frames * 3 }, (_, i) => (i % 3 === 2 ? 0.45 : 0)),
    rootOrientation,
    rootLinearVelocity: Array.from({ length: frames * 3 }, () => 0),
  });
  const normalized = normalizeMotionOrientation(motion);
  const out = normalized.rootOrientation;
  assert.equal(normalized.quaternionOrder, "wxyz", "归一化后标记为 wxyz 顺序");
  assert.ok(Math.abs(out[0] - 1) < 1e-6, "首帧 w 分量应为 1（wxyz 写回）");
  assert.ok(Math.abs(out[1]) < 1e-6 && Math.abs(out[2]) < 1e-6 && Math.abs(out[3]) < 1e-6, "首帧 xyz 应为 0");
  const frame = bridgeMotionFrame(normalized, 0);
  assert.ok(Math.abs(frame.quaternion[0] - 1) < 1e-6, "虚影用 wxyz：首帧 w=1");
});
