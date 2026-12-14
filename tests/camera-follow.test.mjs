// Copyright (c) 2026-2027 zh
/** 内容：验证相机跟随机器人位置并保留初始构图偏移。 */

import assert from "node:assert/strict";
import test from "node:test";

import { followRobot } from "../src/simulator/camera-follow.js";

function cameraState() {
  return {
    camera: { position: { x: 1, y: -2, z: 1.5 } },
    orbit: { target: { x: 0, y: 0, z: 0.4, set(x, y, z) { Object.assign(this, { x, y, z }); } } },
  };
}

test("相机随机器人移动并保持初始构图偏移", () => {
  const state = cameraState();

  followRobot(state.camera, state.orbit, { x: 3, y: -4, z: 1.4 }, -0.6);

  assert.deepEqual({ x: state.orbit.target.x, y: state.orbit.target.y }, { x: 3, y: -4 });
  assert.ok(Math.abs(state.orbit.target.z - 0.8) < 1e-12);
  assert.deepEqual({ x: state.camera.position.x, y: state.camera.position.y }, { x: 4, y: -6 });
  assert.ok(Math.abs(state.camera.position.z - 1.9) < 1e-12);
});

test("重复跟随同一位置不会改变相机位置", () => {
  const state = cameraState();
  followRobot(state.camera, state.orbit, { x: 3, y: -4, z: 1.4 }, -0.6);
  const cameraPosition = { ...state.camera.position };

  followRobot(state.camera, state.orbit, { x: 3, y: -4, z: 1.4 }, -0.6);

  assert.deepEqual(state.camera.position, cameraPosition);
});

test("带跟随状态时低通跟随：步态起伏被滤掉，持续位移仍然跟上", () => {
  const state = cameraState();
  const follow = { x: NaN, y: NaN, z: NaN, ts: NaN, now: 0, tau: 0.2 };
  const rootZ = (value) => ({ x: 3, y: -4, z: value });

  // 第一次调用直接对齐，不从相机原位滑过来。
  followRobot(state.camera, state.orbit, rootZ(1.4), -0.6, follow);
  assert.ok(Math.abs(state.orbit.target.z - 0.8) < 1e-12);

  // 之后每 16 ms 一帧，根位置每帧在 10 mm 上下起伏（约 2 Hz 的步态）：相机高度的单帧变化必须远小于 10 mm。
  let lastZ = state.orbit.target.z, worstStep = 0;
  for (let frame = 1; frame <= 120; frame += 1) {
    follow.now = frame * 16;
    followRobot(state.camera, state.orbit, rootZ(1.4 + (frame % 30 < 15 ? 0.01 : 0)), -0.6, follow);
    worstStep = Math.max(worstStep, Math.abs(state.orbit.target.z - lastZ));
    lastZ = state.orbit.target.z;
  }
  assert.ok(worstStep < 0.002, `相机高度单帧变化 ${worstStep} 应远小于 10 mm 的步态起伏`);

  // 持续位移（走远 / 倒地）：1 s 之后必须基本跟上，不能永远拖着。
  for (let frame = 121; frame <= 190; frame += 1) {
    follow.now = frame * 16;
    followRobot(state.camera, state.orbit, rootZ(0.4), -0.6, follow);
  }
  assert.ok(Math.abs(state.orbit.target.z - (-0.2)) < 0.01);
});

test("跟随状态为空时重新对齐，不会从旧位置滑过来", () => {
  const state = cameraState();
  const follow = { x: NaN, y: NaN, z: NaN, ts: NaN, now: 0, tau: 0.2 };
  followRobot(state.camera, state.orbit, { x: 3, y: -4, z: 1.4 }, -0.6, follow);
  follow.now = 16;
  followRobot(state.camera, state.orbit, { x: 3, y: -4, z: 0.4 }, -0.6, follow);

  // 复位 / 重置镜头之后状态被清空：下一帧必须一步到位。
  follow.x = follow.y = follow.z = follow.ts = NaN;
  follow.now = 32;
  followRobot(state.camera, state.orbit, { x: 3, y: -4, z: 0.4 }, -0.6, follow);

  assert.ok(Math.abs(state.orbit.target.z - (-0.2)) < 1e-12);
  assert.deepEqual({ x: state.camera.position.x, y: state.camera.position.y }, { x: 4, y: -6 });
  assert.ok(Math.abs(state.camera.position.z - 0.9) < 1e-12);
});

test("相机忽略亚毫米摆动并跟随累计位移", () => {
  const { camera, orbit } = cameraState();
  const follow = { now: 0, tau: .2 };
  for (let step = 0; step < 5; step++) {
    follow.now = step * 16;
    followRobot(camera, orbit, { x: step * .0002, y: 0, z: .4 }, 0, follow);
    assert.equal(camera.position.x, 1);
  }
  follow.now = 80;
  followRobot(camera, orbit, { x: .0012, y: 0, z: .4 }, 0, follow);
  assert.ok(camera.position.x > 1 && camera.position.x < 1.0001);
});
