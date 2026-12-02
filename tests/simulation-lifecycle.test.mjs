// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    验证仿真生命周期的启动条件、状态同步与页面隐藏暂停行为。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createSimulationLifecycle } from "../src/simulator/simulation-lifecycle.js";

function createHarness(overrides = {}) {
  const context = {
    policySession: {},
    selectionBusy: false,
    simulation: { running: false },
  };
  const listeners = new Map();
  const document = {
    hidden: false,
    addEventListener(type, listener) { listeners.set(type, listener); },
  };
  const changes = [];
  const lifecycle = createSimulationLifecycle({
    document,
    getContext: () => context,
    period: () => 20,
    step: async () => {},
    onError: (error) => changes.push(["error", error]),
    onStateChange: (running, reason) => changes.push([running, reason]),
    ...overrides,
  });
  return { context, document, listeners, changes, lifecycle };
}

test("仿真生命周期校验页面、资源和切换状态后才启动", async () => {
  const harness = createHarness();
  harness.document.hidden = true;
  assert.equal(harness.lifecycle.start(), false);
  harness.document.hidden = false;
  harness.context.selectionBusy = true;
  assert.equal(harness.lifecycle.start(), false);
  harness.context.selectionBusy = false;
  harness.context.policySession = null;
  assert.equal(harness.lifecycle.start(), false);
  harness.context.policySession = {};
  assert.equal(harness.lifecycle.start(), true);
  assert.equal(harness.context.simulation.running, true);
  assert.equal(harness.lifecycle.start(), false);
  await harness.lifecycle.stop();
  assert.equal(harness.context.simulation.running, false);
  assert.deepEqual(harness.changes, [[true, "started"], [false, "stopped"]]);
});

test("页面隐藏时停止当前仿真并保留继续状态", async () => {
  const harness = createHarness();
  harness.lifecycle.installVisibilityHandler();
  assert.equal(harness.lifecycle.start(), true);
  harness.document.hidden = true;
  harness.listeners.get("visibilitychange")();
  await Promise.resolve();
  assert.equal(harness.context.simulation.running, false);
  assert.deepEqual(harness.changes, [[true, "started"], [false, "hidden"]]);
});

test("切走导致的暂停：回到页面自动继续", async () => {
  const harness = createHarness();
  harness.lifecycle.installVisibilityHandler();
  harness.lifecycle.start();
  assert.equal(harness.context.simulation.running, true);

  harness.document.hidden = true;
  harness.listeners.get("visibilitychange")();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(harness.context.simulation.running, false, "切走后应暂停");

  harness.document.hidden = false;
  harness.listeners.get("visibilitychange")();
  assert.equal(harness.context.simulation.running, true, "回到页面应自动继续");
  assert.deepEqual(harness.changes.at(-1), [true, "resumed"]);

  await harness.lifecycle.stop(); // 收尾：别把 step loop 留在运行态，否则测试进程不退出
});

test("手动暂停：回到页面不应自动继续", async () => {
  const harness = createHarness();
  harness.lifecycle.installVisibilityHandler();
  harness.lifecycle.start();
  await harness.lifecycle.stop({ reason: "stopped" });
  assert.equal(harness.context.simulation.running, false);

  harness.document.hidden = false;
  harness.listeners.get("visibilitychange")();
  assert.equal(harness.context.simulation.running, false, "手动暂停必须保持暂停");
});
