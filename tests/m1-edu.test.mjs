// Copyright (c) 2026-2027 zh
/**
 * 内容：验证 M1-EDU 速度策略的观测排列、缩放和五帧历史。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { appendM1EduHistory, buildM1EduObservation, fromM1EduPolicyOrder, M1_EDU_HISTORY_LENGTH, M1_EDU_OBSERVATION_SIZE, M1_EDU_PHASE_PERIOD, toM1EduPolicyOrder } from "../src/simulator/m1-edu.js";

const createInput = (overrides = {}) => ({
  command: [0.1, -0.05, 0.4],
  angularVelocity: [1, 2, 3],
  projectedGravity: [4, 5, 6],
  jointPosition: Array.from({ length: 18 }, (_, index) => index + 10),
  defaultPose: Array(18).fill(10),
  action: Array.from({ length: 18 }, (_, index) => index + 30),
  phase: .25,
  walking: true,
  ...overrides,
});

test("M1-EDU 观测按速度指令、机身状态、关节位置、动作和步态相位排列", () => {
  const observation = buildM1EduObservation(createInput());
  assert.equal(observation.length, M1_EDU_OBSERVATION_SIZE);
  [0.4, -0.05, 0.4, 1.5, 3, 4.5].forEach((value, index) => assert.ok(Math.abs(observation[index] - value) < 1e-6));
  assert.deepEqual(Array.from(observation.slice(6, 9)), [4, 5, 6]);
  assert.deepEqual(Array.from(observation.slice(9, 27)), Array.from({ length: 18 }, (_, index) => index));
  assert.deepEqual(Array.from(observation.slice(27, 45)), Array.from({ length: 18 }, (_, index) => index + 30));
  assert.ok(Math.abs(observation[45] - 1) < 1e-6);
  assert.ok(Math.abs(observation[46]) < 1e-6);
});

test("无速度指令时步态相位归零，历史按最旧到最新排列", () => {
  const observation = buildM1EduObservation(createInput({ walking: false }));
  assert.deepEqual(Array.from(observation.slice(-2)), [0, 0]);
  const history = new Float32Array(M1_EDU_HISTORY_LENGTH * M1_EDU_OBSERVATION_SIZE);
  appendM1EduHistory(history, observation);
  assert.equal(history[history.length - 1], 0);
  const next = new Float32Array(M1_EDU_OBSERVATION_SIZE).fill(7);
  appendM1EduHistory(history, next);
  assert.deepEqual(Array.from(history.slice(3 * M1_EDU_OBSERVATION_SIZE, 4 * M1_EDU_OBSERVATION_SIZE)), Array.from(observation));
  assert.deepEqual(Array.from(history.slice(-M1_EDU_OBSERVATION_SIZE)), Array.from(next));
});


test("M1-EDU 步态相位周期与训练配置一致", () => {
  assert.equal(M1_EDU_PHASE_PERIOD, 1.2);
});

test("M1-EDU 策略顺序与部署仓库一致", () => {
  const modelOrder = Array.from({ length: 18 }, (_, index) => index);
  const policyOrder = toM1EduPolicyOrder(modelOrder);
  assert.deepEqual(policyOrder, [12, 13, 14, 0, 1, 2, 3, 4, 5, 15, 16, 17, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(fromM1EduPolicyOrder(policyOrder), modelOrder);
});
