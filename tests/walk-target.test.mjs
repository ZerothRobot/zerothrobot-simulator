// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    验证 Simulator 自动行走指令的方向、转向和目标停止行为。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { walkingCommand, wrapAngle } from "../src/simulator/walk-target.js";

const commandTo = (targetX, targetY, yaw = 0, x = 0, y = 0) => walkingCommand({
  x, y, yaw, targetX, targetY, speed: 0.8, yawSpeed: 0.8,
});

test("正前方目标生成前进指令且不要求转向", () => {
  assert.deepEqual(commandTo(2, 0), { arrived: false, distance: 2, vx: 0.8, vy: 0, yaw: 0 });
});

test("侧向目标优先产生转向指令", () => {
  const command = commandTo(0, 2);
  assert.ok(Math.abs(command.vx) < 1e-12);
  assert.equal(command.yaw, 0.8);
});

test("目标进入停止半径时速度归零", () => {
  assert.deepEqual(commandTo(0.05, 0), { arrived: true, distance: 0.05, vx: 0, vy: 0, yaw: 0 });
});

test("接近目标时按距离减速，0.6 m 外才是全速", () => {
  const near = commandTo(0.3, 0);
  const far = commandTo(0.9, 0);
  assert.ok(near.vx > 0 && near.vx < far.vx, `${near.vx} 应小于 ${far.vx}`);
  assert.equal(far.vx, 0.8);
  // 到点半径外一点点也要给一个蠕动速度，而不是零
  assert.ok(commandTo(0.1, 0).vx > 0);
});

test("角度差跨越负 π 边界时取最短转向", () => {
  assert.ok(Math.abs(wrapAngle(-Math.PI - 0.1) - (Math.PI - 0.1)) < 1e-10);
});
