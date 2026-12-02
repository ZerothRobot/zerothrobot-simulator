// Copyright (c) 2026-2027 zh
/**
 * 内容：验证仿真器策略按机器人筛选及任务类型导航规则。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { policiesForRobot, supportsPointNavigation } from "../src/simulator/policy-selection.js";
import { policies, robots } from "../src/simulator/config.js";

test("策略列表仅包含所选机器人的策略并明确任务类型", () => {
  const registry = {
    m1Velocity: { robot: "m1_edu", taskType: "velocity" },
    bridgeTracking: { robot: "bridge", taskType: "tracking" },
    origoVelocity: { robot: "origo", taskType: "velocity" },
  };
  assert.deepEqual(policiesForRobot(registry, "m1_edu").map(([key]) => key), ["m1Velocity"]);
  assert.deepEqual(policiesForRobot(registry, "bridge").map(([key]) => key), ["bridgeTracking"]);
  const entries = policiesForRobot(policies, "origo");
  assert.deepEqual(entries.map(([key]) => key), ["origoRlJaxPosture", "origoSuperMimic"]);
  assert.deepEqual(policiesForRobot(policies, "m1Edu").map(([key]) => key), ["m1EduVelocity"]);
  // bridge 现在有两个策略：动作跟踪（cuboi）与速度行走（98_01 walk）
  assert.deepEqual(
    policiesForRobot(policies, "bridge").map(([key]) => key),
    ["bridgeWalk", "bridgeMotion"],
  );
  assert.equal(entries.find(([key]) => key === "origoRlJaxPosture")[1].taskType, "velocity");
  assert.equal(entries.find(([key]) => key === "origoSuperMimic")[1].taskType, "tracking");
  const bridgeEntries = policiesForRobot(policies, "bridge");
  assert.equal(bridgeEntries.find(([key]) => key === "bridgeWalk")[1].taskType, "velocity");
  // Mini3 四动作是"一栏"：一个策略入口 + 动作列表
  const motion = bridgeEntries.find(([key]) => key === "bridgeMotion")[1];
  assert.equal(motion.label, "全身动作跟踪");
  assert.equal(motion.taskType, "tracking");
  assert.equal(motion.mode, "bridgeMotion");
  assert.deepEqual(motion.motions.map((entry) => entry.id), ["mengguwu", "breaking", "backflip", "backtuck"]);
  for (const entry of motion.motions) assert.match(entry.file, /^\/motions\/bridge\//);
  assert.equal(motion.imuDelayTicks, 1);
  assert.equal(motion.motorDelaySteps, 4);
  assert.equal(supportsPointNavigation(policies.bridgeWalk), true);
  assert.deepEqual(policiesForRobot(policies, "unknown"), []);
});

test("Roborigo 仅保留默认速度跟踪并移除地形实验", () => {
  assert.equal(robots.origo.defaultPolicy, "origoRlJaxPosture");
  assert.equal(policies.origoRlJaxPosture.label, "速度跟踪");
  assert.equal(policies.origoRlJaxTerrainEval, undefined);
  assert.match(policies.origoRlJaxPosture.file, /^\/policies\/.*\.onnx$/);
  assert.equal(policies.origoRlJaxPosture.jsManifest, "/policies/origo/velocity/origo-rl-jax-scratch-82250.json");
  assert.equal(policies.origoRlJaxPosture.jsWeights, "/policies/origo/velocity/origo-rl-jax-scratch-82250.bin");
  assert.equal(policies.origoRlJaxPosture.inputSize, 288);
});

test("速度跟踪入口的限幅按各机器人实测边界设定", () => {
  // 曾经想统一成 ±1/±0.6/±0.8，但实测：M1-EDU 在 vx 0.4 于 2.3 s 摔倒（0.2/0.3 稳定），
  // Bridge 在 vx 0.5 原地不动（0.35 正常行走）。所以限幅按机型分别给，不强行统一。
  const expected = {
    bridgeWalk: { vx: [-.35, .35], vy: [-.2, .2], yaw: [-.6, .6] },
    m1EduVelocity: { vx: [-.3, .3], vy: [-.12, .12], yaw: [-.8, .8] },
    origoRlJaxPosture: { vx: [-1, 1], vy: [-.6, .6], yaw: [-.8, .8] },
    origoAmp: { vx: [-1, 1], vy: [-.6, .6], yaw: [-.8, .8] },
  };
  for (const [key, ranges] of Object.entries(expected)) {
    assert.match(policies[key].label, /速度跟踪/);
    assert.deepEqual(policies[key].commandRanges, ranges, `${key} 限幅`);
  }
  for (const policy of Object.values(policies)) {
    assert.doesNotMatch(policy.label ?? "", /平地行走/);
  }
});

test("点击导航对所有地形开放，只要求速度指令策略", () => {
  assert.equal(supportsPointNavigation(policies.origoAmp), true);
  assert.equal(supportsPointNavigation(policies.origoSuperMimic), false);
  const flat = { kind: "flat", elements: [] };
  const obstacle = { kind: "obstacle_mix", elements: [{}] };
  assert.equal(supportsPointNavigation(policies.origoAmp, flat), true);
  assert.equal(supportsPointNavigation(policies.origoAmp, obstacle), true);
});
