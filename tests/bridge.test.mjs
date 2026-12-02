// Copyright (c) 2026-2027 zh
/**
 * 内容：验证 Bridge 策略的观测历史初始化、更新和参考目标排列。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { appendBridgeHistory, buildBridgeGoal, formatBridgeHistory, initializeBridgeHistory, BRIDGE_GOAL_SIZE, BRIDGE_HISTORY_LENGTH, BRIDGE_OBSERVATION_SIZE } from "../src/simulator/bridge.js";

test("Bridge 重置时将首个观测帧重复填入历史", () => {
  const observation = Float32Array.from({ length: BRIDGE_OBSERVATION_SIZE }, (_, index) => index + 1);
  const history = new Float32Array(BRIDGE_HISTORY_LENGTH * BRIDGE_OBSERVATION_SIZE);
  initializeBridgeHistory(history, observation);
  assert.ok(Array.from(history).every(Number.isFinite));
  for (let frame = 0; frame < BRIDGE_HISTORY_LENGTH; frame += 1) assert.deepEqual(Array.from(history.slice(frame * observation.length, (frame + 1) * observation.length)), Array.from(observation));
});

test("Bridge 历史按契约分组排列，后续观测追加到最新帧", () => {
  const history = new Float32Array(BRIDGE_HISTORY_LENGTH * BRIDGE_OBSERVATION_SIZE);
  const first = Float32Array.from({ length: BRIDGE_OBSERVATION_SIZE }, (_, index) => index + 1);
  const next = Float32Array.from({ length: BRIDGE_OBSERVATION_SIZE }, (_, index) => index + 101);
  initializeBridgeHistory(history, first);
  appendBridgeHistory(history, next);
  const packed = formatBridgeHistory(history);
  assert.equal(packed.length, BRIDGE_HISTORY_LENGTH * BRIDGE_OBSERVATION_SIZE);
  assert.deepEqual(Array.from({ length: 10 }, (_, frame) => packed[frame * 21]), [1, 1, 1, 1, 1, 1, 1, 1, 1, 101]);
  assert.deepEqual(Array.from({ length: 10 }, (_, frame) => packed[210 + frame * 21]), [22, 22, 22, 22, 22, 22, 22, 22, 22, 122]);
  assert.ok(Array.from(packed).every(Number.isFinite));
});

test("Bridge 参考目标按 52 维帧排列并填入参考重力和根部高度", () => {
  const goal = buildBridgeGoal(.43625);
  assert.equal(goal.length, BRIDGE_GOAL_SIZE);
  for (let frame = 0; frame < 10; frame += 1) {
    const offset = frame * 52;
    assert.deepEqual(Array.from(goal.slice(offset + 42, offset + 45)), [0, 0, -1]);
    assert.ok(Math.abs(goal[offset + 51] - .43625) < 1e-7);
  }
  assert.ok(Array.from(goal).every(Number.isFinite));
});
