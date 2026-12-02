// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    验证 Mini3 Walk（98_01）的关节序换算、默认角、动作缩放与 10 帧观测拼接。
 */

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  BRIDGE_WALK_DEFAULT_POSE,
  BRIDGE_WALK_FRAME_SIZE,
  BRIDGE_WALK_HISTORY,
  BRIDGE_WALK_INPUT_SIZE,
  BRIDGE_WALK_MODEL_TO_SIM,
  BRIDGE_WALK_REFERENCE,
  bridgeWalkReferenceInput,
  buildBridgeWalkFrame,
  flattenBridgeWalkHistory,
  fromBridgeWalkPolicyOrder,
  pushBridgeWalkFrame,
  toBridgeWalkModelOrder,
} from "../src/simulator/bridge-walk.js";
import { bridgeJointNames } from "../src/simulator/config.js";

const ALIGNMENT = JSON.parse(readFileSync(new URL("../public/policies/bridge/walk/walk_alignment.json", import.meta.url), "utf8"));

test("模型序与 alignment.json 的 model_names / physical 映射一致", () => {
  const modelNames = ALIGNMENT.joints.model_names;
  const joined = BRIDGE_WALK_MODEL_TO_SIM.map((simIndex) => bridgeJointNames[simIndex]);
  assert.deepEqual(joined, modelNames, "模型序换算后应与 model_names 完全一致");

  // physical_to_model 逐项核对（仿真器关节序 == alignment 的 physical 序里除腰部位置外相同）
  const physical = ALIGNMENT.joints.physical_names;
  const simToModel = bridgeJointNames.map((name) => modelNames.indexOf(name));
  const expected = bridgeJointNames.map((name) => physical.indexOf(name))
    .map((physicalIndex) => ALIGNMENT.joints.physical_to_model[physicalIndex]);
  assert.deepEqual(simToModel, expected);
});

test("默认角换算到模型序后与 default_pos_model_order_rad 一致", () => {
  const modelOrder = toBridgeWalkModelOrder(BRIDGE_WALK_DEFAULT_POSE);
  ALIGNMENT.default_pos_model_order_rad.forEach((value, index) => {
    assert.ok(Math.abs(modelOrder[index] - value) < 1e-12, `第 ${index} 项 ${modelOrder[index]} vs ${value}`);
  });
});

test("单帧 72 维的切片布局", () => {
  const jointPosition = [...BRIDGE_WALK_DEFAULT_POSE];
  jointPosition[0] += 0.1;          // 仿真器 0 号 = left_hip_pitch = 模型 0 号
  const jointVelocity = new Array(21).fill(0);
  jointVelocity[0] = 1.5;
  const previousAction = new Array(21).fill(0);
  previousAction[0] = 7;
  const frame = buildBridgeWalkFrame({
    angularVelocity: [0.1, 0.2, 0.3],
    projectedGravity: [0, 0, -1],
    command: [0.2, -0.1, 0.5],
    jointPosition,
    jointVelocity,
    previousAction,
  });
  assert.equal(frame.length, BRIDGE_WALK_FRAME_SIZE);
  // Float32Array 存的是 float32，比较要带容差
  const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: ${actual} vs ${expected}`);
  [0.1, 0.2, 0.3].forEach((value, index) => near(frame[index], value, `ang[${index}]`));
  [0, 0, -1].forEach((value, index) => near(frame[3 + index], value, `gravity[${index}]`));
  [0.2, -0.1, 0.5].forEach((value, index) => near(frame[6 + index], value, `cmd[${index}]`));
  assert.ok(Math.abs(frame[9] - 0.1) < 1e-6, "关节角偏离默认角 0.1");
  assert.ok(Math.abs(frame[30] - 1.5) < 1e-6, "关节速度");
  assert.ok(Math.abs(frame[51] - 7) < 1e-6, "上一拍动作");
});

test("观测整帧裁剪到 ±100、非有限值清零", () => {
  const frame = buildBridgeWalkFrame({
    angularVelocity: [500, 0, 0],
    projectedGravity: [0, 0, -1],
    command: [0, 0, 0],
    jointPosition: [NaN, ...new Array(20).fill(0)],
    jointVelocity: new Array(21).fill(1e6),
    previousAction: new Array(21).fill(0),
  });
  assert.equal(frame[0], 100);
  assert.equal(frame[9], 0, "NaN 关节角应清零");
  assert.ok(frame.slice(30, 51).every((value) => value === 100));
});

test("10 帧历史：首帧填满，之后滚动，拼成 720", () => {
  const frames = [];
  const first = new Float32Array(BRIDGE_WALK_FRAME_SIZE).fill(1);
  pushBridgeWalkFrame(frames, first);
  assert.equal(frames.length, BRIDGE_WALK_HISTORY);
  assert.ok(frames.every((frame) => frame === first), "首帧应复制填满 10 帧");

  const second = new Float32Array(BRIDGE_WALK_FRAME_SIZE).fill(2);
  pushBridgeWalkFrame(frames, second);
  assert.equal(frames.length, BRIDGE_WALK_HISTORY);
  assert.equal(frames[8][0], 1, "倒数第二帧仍是旧帧");
  assert.equal(frames[9][0], 2, "最新帧在末尾");

  const flat = flattenBridgeWalkHistory(frames);
  assert.equal(flat.length, BRIDGE_WALK_INPUT_SIZE);
  assert.equal(flat[0], 1, "旧帧在前");
  assert.equal(flat[BRIDGE_WALK_INPUT_SIZE - 1], 2, "新帧在后");
});

test("模型输出换序 + 裁剪到 ±100", () => {
  const modelActions = new Array(21).fill(0);
  modelActions[0] = 250;    // 超限 -> 100
  modelActions[2] = -0.5;   // 模型 2 号 = 仿真器 12 号（腰部）
  const sim = fromBridgeWalkPolicyOrder(modelActions);
  assert.equal(sim[BRIDGE_WALK_MODEL_TO_SIM[0]], 100);
  assert.equal(sim[12], -0.5);
  assert.equal(sim[BRIDGE_WALK_MODEL_TO_SIM[11]], 0);
});

test("参考输入长度与内容符合 alignment 的 offline_reference", () => {
  const input = bridgeWalkReferenceInput();
  assert.equal(input.length, 720);
  const frame = ALIGNMENT.offline_reference.input_frame;
  for (let index = 0; index < frame.length; index += 1) {
    assert.equal(input[index], frame[index]);
  }
  assert.equal(input[72 + 5], -1, "第二帧也应是同一帧");
  assert.equal(BRIDGE_WALK_REFERENCE.expectedActionsModelOrder.length, 21);
  assert.equal(BRIDGE_WALK_REFERENCE.expectedTargetPhysicalRad.length, 21);
});
