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
