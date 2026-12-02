// Copyright (c) 2026-2027 zh
/**
 * 内容：验证仿真器策略按机器人筛选及任务类型导航规则。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { policiesForRobot, supportsPointNavigation } from "../src/simulator/policy-selection.js";
import { policies } from "../src/simulator/config.js";

test("策略列表仅包含所选机器人的策略并明确任务类型", () => {
  const registry = {
    m1Velocity: { robot: "m1_edu", taskType: "velocity" },
    bridgeTracking: { robot: "bridge", taskType: "tracking" },
    origoVelocity: { robot: "origo", taskType: "velocity" },
  };
  assert.deepEqual(policiesForRobot(registry, "m1_edu").map(([key]) => key), ["m1Velocity"]);
  assert.deepEqual(policiesForRobot(registry, "bridge").map(([key]) => key), ["bridgeTracking"]);
  const entries = policiesForRobot(policies, "origo");
  assert.deepEqual(entries.map(([key]) => key), ["origoAmp", "origoSuperMimic"]);
  assert.deepEqual(policiesForRobot(policies, "m1Edu").map(([key]) => key), ["m1EduVelocity"]);
  assert.deepEqual(policiesForRobot(policies, "bridge").map(([key]) => key), ["bridgeCuboi"]);
  assert.equal(entries.find(([key]) => key === "origoAmp")[1].taskType, "velocity");
  assert.equal(entries.find(([key]) => key === "origoSuperMimic")[1].taskType, "tracking");
  assert.deepEqual(policiesForRobot(policies, "unknown"), []);
});

test("双击导航仅对平地且无自定义障碍的速度策略开放", () => {
  const flat = { kind: "flat", elements: [] };
  assert.equal(supportsPointNavigation(policies.origoAmp, flat), true);
  assert.equal(supportsPointNavigation(policies.origoSuperMimic, flat), false);
  assert.equal(supportsPointNavigation(policies.origoAmp, { kind: "slope", elements: [] }), false);
  assert.equal(supportsPointNavigation(policies.origoAmp, { kind: "flat", elements: [{}] }), false);
});
