// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    验证仿真错误分类：内存、WebGL、网络、策略与未知错误各给出可操作提示。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { classifySimulatorError } from "../src/simulator/errors.js";

test("RangeError 与 WASM 内存消息归类为内存不足", () => {
  assert.equal(classifySimulatorError(new RangeError("Array buffer allocation failed")).kind, "memory");
  assert.equal(classifySimulatorError(new Error("Cannot enlarge memory arrays")).kind, "memory");
  assert.equal(classifySimulatorError(new Error("Aborted(OOM)")).kind, "memory");
});

test("WebGL 相关错误归类为渲染上下文问题", () => {
  assert.equal(classifySimulatorError(new Error("Error creating WebGL context.")).kind, "webgl");
  assert.equal(classifySimulatorError(new Error("WebGL context lost")).kind, "webgl");
});

test("下载与网络错误归类为网络问题", () => {
  assert.equal(classifySimulatorError(new Error("Failed to fetch")).kind, "network");
  assert.equal(classifySimulatorError(new Error("资源加载失败 (404): /meshes.bin")).kind, "network");
});

test("策略加载与维度校验错误归类为策略问题", () => {
  assert.equal(classifySimulatorError(new Error("策略输入输出维度与机器人配置不匹配")).kind, "policy");
  assert.equal(classifySimulatorError(new Error("Can't create a session. ERROR_CODE")).kind, "policy");
});

test("未知错误兜底且提示包含刷新建议", () => {
  const result = classifySimulatorError(new Error("something odd"));
  assert.equal(result.kind, "unknown");
  assert.ok(result.hint.includes("刷新"));
});

test("每类提示都包含中文与英文说明", () => {
  for (const message of ["Cannot enlarge memory", "WebGL context lost", "Failed to fetch", "策略加载失败", "odd"]) {
    const { hint } = classifySimulatorError(new Error(message));
    assert.ok(/[\u4e00-\u9fff]/.test(hint), hint);
    assert.ok(/[A-Za-z]{3,}/.test(hint), hint);
  }
});