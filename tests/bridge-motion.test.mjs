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
    // 资产里是 xyzw：x=1、y=frame/10；解析后应转成 wxyz = (0, 1, frame/10, 0)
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
  // 姿态窗口第 0 帧 = 参考第 5 帧（tick + 0）；解析后按 wxyz 排布：w=+0、x=+1、y=+2、z=+3
  assert.ok(Math.abs(goals.ref_root_orientation[0]) < 1e-6, "首帧 w = 0");
  assert.ok(Math.abs(goals.ref_root_orientation[1] - 1) < 1e-6, "首帧 x = 1");
  assert.ok(Math.abs(goals.ref_root_orientation[2] - 0.5) < 1e-6, "首帧 y = frame/10");
  assert.ok(Math.abs(goals.ref_root_orientation[11 * 4 + 2] - 1.6) < 1e-6, "末帧 y = 1.6");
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
    assert.ok(Math.abs(goals.ref_root_orientation[frame * 4 + 2] - 0.7) < 1e-6, `姿态窗口第 ${frame} 帧`);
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

test("姿态归一化（诊断开关）：首帧变单位四元数，顺序保持 wxyz", async () => {
  const { normalizeMotionOrientation } = await import("../src/simulator/bridge-motion.js");
  const frames = 3;
  const rootOrientation = [];
  for (let frame = 0; frame < frames; frame += 1) {
    // 资产文件里是 xyzw：绕 z 轴 30° → (x,y,z,w) = (0, 0, sin15°, cos15°)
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

test("参考刚性旋转到零偏航：朝向、根位置、线速度一起转，关节不动", async () => {
  const { parseBridgeMotion, rotateMotionToZeroYaw, bridgeMotionGoals } = await import("../src/simulator/bridge-motion.js");
  const frames = 3;
  const yawDeg = 160;
  const half = (yawDeg * Math.PI / 180) / 2;
  // 文件顺序 xyzw：绕 z 轴 yawDeg
  const rootOrientation = [];
  for (let frame = 0; frame < frames; frame += 1) rootOrientation.push(0, 0, Math.sin(half), Math.cos(half));
  const rootPosition = [];
  for (let frame = 0; frame < frames; frame += 1) rootPosition.push(1, 0, 0.45);
  const motion = parseBridgeMotion({
    version: 1, robot: "bridge", fps: 50, action: "unit", title: "单元测试", frames,
    jointPosition: Array.from({ length: frames * 21 }, (_, i) => i),
    jointVelocity: Array.from({ length: frames * 21 }, () => 0),
    rootPosition,
    rootOrientation,
    rootLinearVelocity: Array.from({ length: frames * 3 }, () => 0),
  });
  const rotated = rotateMotionToZeroYaw(motion);
  // 首帧朝向应变成单位四元数（yaw ≈ 0）
  assert.ok(Math.abs(rotated.rootOrientation[0] - 1) < 1e-6, "首帧 w ≈ 1");
  assert.ok(Math.abs(rotated.rootOrientation[3]) < 1e-5, "首帧 z ≈ 0");
  // 位置绕 z 转 −160°：(1,0) → (cos160°, −sin160°)
  const cos = Math.cos(yawDeg * Math.PI / 180), sin = Math.sin(yawDeg * Math.PI / 180);
  assert.ok(Math.abs(rotated.rootPosition[0] - cos) < 1e-5, "x 分量按 −yaw 旋转");
  assert.ok(Math.abs(rotated.rootPosition[1] + sin) < 1e-5, "y 分量按 −yaw 旋转");
  assert.ok(Math.abs(rotated.rootPosition[2] - 0.45) < 1e-6, "z 不变");
  // 关节参考不受旋转影响
  const before = bridgeMotionGoals(motion, 0).ref_joint_position;
  const after = bridgeMotionGoals(rotated, 0).ref_joint_position;
  assert.deepEqual(Array.from(after), Array.from(before));
});

test("参考张量必须与交付包 golden 一致（防止再被归一化或换序改坏）", async () => {
  const { readFileSync } = await import("node:fs");
  const { gunzipSync } = await import("node:zlib");
  const { parseBridgeMotion, bridgeMotionGoals } = await import("../src/simulator/bridge-motion.js");

  // 夹具来自交付包 v1.1/mengguwu/tests/dance_hold_reset_expected.npz 的若干拍，
  // 是"运行时该喂给策略的参考"。历史上出过一次偏差：把参考按首帧归一化（q0^-1·q），
  // 相当于把整段参考旋转首帧偏航角（霹雳舞 160°），导致脚步发飘、摔倒。
  const fixture = JSON.parse(readFileSync("tests/fixtures/mini3-v11/mengguwu-ref-window.json", "utf8"));
  const motion = parseBridgeMotion(gunzipSync(readFileSync(`public/motions/bridge/${fixture.motion}.json.gz`)).toString("utf8"));
  assert.equal(motion.frames, fixture.frames, "帧数应与交付包一致");
  assert.equal(motion.fps, fixture.fps, "帧率应与交付包一致");

  const tolerance = fixture.tolerance;
  for (const tick of fixture.ticks) {
    const goals = bridgeMotionGoals(motion, tick);
    const expectedJoints = fixture.ref_joint_position[String(tick)];
    const expectedOrientation = fixture.ref_root_orientation[String(tick)];
    let jointError = 0;
    for (let i = 0; i < expectedJoints.length; i += 1) {
      jointError = Math.max(jointError, Math.abs(goals.ref_joint_position[i] - expectedJoints[i]));
    }
    let orientationError = 0;
    for (let i = 0; i < expectedOrientation.length; i += 1) {
      orientationError = Math.max(orientationError, Math.abs(goals.ref_root_orientation[i] - expectedOrientation[i]));
    }
    assert.ok(jointError < tolerance, `tick ${tick} 参考关节窗口偏差 ${jointError.toExponential(2)}`);
    assert.ok(orientationError < tolerance, `tick ${tick} 参考姿态窗口偏差 ${orientationError.toExponential(2)}`);
  }
});
