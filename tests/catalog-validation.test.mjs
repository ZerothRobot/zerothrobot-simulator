// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验 Simulator 机器人与策略契约检查器。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { assertSimulatorCatalog, validateSimulatorCatalog } from "../src/simulator/catalog-validation.js";
import { policies, robots } from "../src/simulator/config.js";

const clone = (value) => JSON.parse(JSON.stringify(value));

test("当前机器人与策略目录满足契约", () => {
  assert.deepEqual(validateSimulatorCatalog(robots, policies), []);
  assert.doesNotThrow(() => assertSimulatorCatalog(robots, policies));
});

test("缺失默认策略、关节向量长度和输入维度会返回可定位错误", () => {
  const invalidRobots = clone(robots);
  const invalidPolicies = clone(policies);
  invalidRobots.origo.defaultPolicy = "missing";
  invalidPolicies.origoAmp.actionScale.pop();
  invalidPolicies.origoSuperMimic.inputSize = 0;

  const errors = validateSimulatorCatalog(invalidRobots, invalidPolicies);
  assert.ok(errors.some((error) => error.includes("robots.origo.defaultPolicy")));
  assert.ok(errors.some((error) => error.includes("policies.origoAmp.actionScale")));
  assert.ok(errors.some((error) => error.includes("policies.origoSuperMimic.inputSize")));
});

test("异常控制范围与跨机器人策略引用会被拒绝", () => {
  const invalidRobots = clone(robots);
  const invalidPolicies = clone(policies);
  invalidRobots.bridge.defaultPolicy = "origoAmp";
  invalidPolicies.bridgeCuboi.commandRanges.vx = [1, -1];

  const errors = validateSimulatorCatalog(invalidRobots, invalidPolicies);
  assert.ok(errors.some((error) => error.includes("robots.bridge.defaultPolicy")));
  assert.ok(errors.some((error) => error.includes("policies.bridgeCuboi.commandRanges.vx")));
});
