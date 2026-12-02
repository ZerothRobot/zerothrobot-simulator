// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    验证第一人称相机的平滑、俯仰限制、偏头回正、行走起伏与朝向解算。
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  bodyOrientation,
  createFirstPersonCamera,
  lookBy,
  lookTarget,
  PITCH_LIMIT,
  resetFirstPersonCamera,
  updateFirstPersonCamera,
} from "../src/simulator/fpv-camera.js";

const input = (overrides = {}) => ({
  dt: 1 / 60,
  base: [0, 0, 0.4],
  yaw: 0,
  pitch: 0,
  velocity: [0, 0],
  eyeHeight: 0.3,
  eyeForward: 0.3,
  now: 0,
  ...overrides,
});

test("首帧直接吸附到锚点，之后平滑逼近", () => {
  const camera = createFirstPersonCamera();
  updateFirstPersonCamera(camera, input({ now: 1000 }));
  assert.deepEqual(camera.position.map((v) => Number(v.toFixed(3))), [0.3, 0, 0.7]);

  // 机身瞬移 1 m，相机不应该一步到位
  updateFirstPersonCamera(camera, input({ base: [1, 0, 0.4], now: 1016 }));
  assert.ok(camera.position[0] > 0.3 && camera.position[0] < 1.3, "应该只走了一部分");

  // 持续若干帧后收敛
  for (let index = 0; index < 60; index += 1) updateFirstPersonCamera(camera, input({ base: [1, 0, 0.4], now: 1032 + index * 16 }));
  assert.ok(Math.abs(camera.position[0] - 1.3) < 0.02, `收敛到 1.3，实际 ${camera.position[0]}`);
});

test("俯仰被限制在 ±80°", () => {
  const camera = createFirstPersonCamera();
  lookBy(camera, 0, -100000, 0.0032, 0);
  assert.ok(Math.abs(camera.lookPitch - PITCH_LIMIT) < 1e-9);
  lookBy(camera, 0, 100000, 0.0032, 0);
  assert.ok(Math.abs(camera.lookPitch + PITCH_LIMIT) < 1e-9);
});

test("偏头在停手 1.2 s 后自动回正", () => {
  const camera = createFirstPersonCamera();
  lookBy(camera, 200, 0, 0.0032, 0);
  assert.ok(Math.abs(camera.lookYaw) > 0.3);
  // 刚松手时不动
  updateFirstPersonCamera(camera, input({ now: 200 }));
  assert.ok(Math.abs(camera.lookYaw) > 0.3);
  // 过了延迟开始回正
  for (let index = 0; index < 120; index += 1) updateFirstPersonCamera(camera, input({ now: 1300 + index * 16 }));
  assert.ok(Math.abs(camera.lookYaw) < 0.05, `回正后剩余 ${camera.lookYaw}`);
});

test("行走时才有起伏，静止不晃", () => {
  const still = createFirstPersonCamera();
  updateFirstPersonCamera(still, input({ now: 0 }));
  const stillZ = still.position[2];
  for (let index = 1; index < 30; index += 1) updateFirstPersonCamera(still, input({ now: index * 16 }));
  assert.ok(Math.abs(still.position[2] - stillZ) < 1e-6, "静止不应有起伏");

  const walking = createFirstPersonCamera();
  const heights = [];
  for (let index = 0; index < 40; index += 1) {
    updateFirstPersonCamera(walking, input({ velocity: [0.4, 0], now: index * 16 }));
    heights.push(walking.position[2]);
  }
  const spread = Math.max(...heights) - Math.min(...heights);
  assert.ok(spread > 0.004 && spread < 0.02, `起伏幅度 ${spread}`);
});

test("偏航叠加：镜头朝向 = 机身朝向 + 偏头，视点方向单位化", () => {
  const camera = createFirstPersonCamera();
  lookBy(camera, -100, 0, 0.0032, 0);
  updateFirstPersonCamera(camera, input({ yaw: Math.PI / 2, now: 0 }));
  assert.ok(Math.abs(camera.yaw - (Math.PI / 2 + camera.lookYaw)) < 1e-9);
  const target = lookTarget(camera, 1);
  const length = Math.hypot(target[0] - camera.position[0], target[1] - camera.position[1], target[2] - camera.position[2]);
  assert.ok(Math.abs(length - 1) < 1e-9, `注视点距离 ${length}`);
});

test("机身四元数解算 yaw / pitch（Z 向上）", () => {
  const identity = bodyOrientation([0, 0, 0, 1]);
  assert.ok(Math.abs(identity.yaw) < 1e-9 && Math.abs(identity.pitch) < 1e-9);

  // 绕 Z 转 90°
  const half = Math.PI / 4;
  const yawOnly = bodyOrientation([0, 0, Math.sin(half), Math.cos(half)]);
  assert.ok(Math.abs(yawOnly.yaw - Math.PI / 2) < 1e-9, `yaw=${yawOnly.yaw}`);

  // 绕 Y 转 30°（俯仰）
  const pitchHalf = (30 * Math.PI / 180) / 2;
  const pitchOnly = bodyOrientation([0, Math.sin(pitchHalf), 0, Math.cos(pitchHalf)]);
  assert.ok(Math.abs(pitchOnly.pitch - 30 * Math.PI / 180) < 1e-6, `pitch=${pitchOnly.pitch}`);

  const camera = createFirstPersonCamera();
  resetFirstPersonCamera(camera);
  assert.equal(camera.ready, false);
});
