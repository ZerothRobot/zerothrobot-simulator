// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    验证触屏长按导航状态机：定时触发、位移取消、提前松手取消、多指互斥。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createLongPress } from "../src/simulator/long-press.js";

function setup(options = {}) {
  const calls = { start: [], trigger: [], cancel: [] };
  const timers = new Map();
  let nextHandle = 1;
  const press = createLongPress({
    delayMs: 500,
    moveThreshold: 10,
    onStart: (x, y) => calls.start.push([x, y]),
    onTrigger: (x, y) => calls.trigger.push([x, y]),
    onCancel: (x, y) => calls.cancel.push([x, y]),
    schedule: (fn, ms) => { const handle = nextHandle++; timers.set(handle, { fn, ms }); return handle; },
    unschedule: (handle) => timers.delete(handle),
    ...options,
  });
  const fire = () => { for (const [handle, { fn }] of [...timers]) { timers.delete(handle); fn(); } };
  return { press, calls, timers, fire };
}

test("按住超过阈值时长后在原始按压点触发", () => {
  const { press, calls, fire } = setup();
  press.start(1, 100, 200);
  press.move(1, 104, 203);
  fire();
  assert.deepEqual(calls.trigger, [[100, 200]]);
  assert.equal(press.active, false);
});

test("位移超过阈值立即取消且不触发", () => {
  const { press, calls, timers, fire } = setup();
  press.start(1, 100, 200);
  press.move(1, 111, 200);
  assert.equal(press.active, false);
  assert.equal(timers.size, 0);
  assert.deepEqual(calls.cancel, [[100, 200]]);
  fire();
  assert.deepEqual(calls.trigger, []);
});

test("阈值内的小幅抖动不取消", () => {
  const { press, calls, fire } = setup();
  press.start(1, 100, 200);
  press.move(1, 106, 207);
  assert.equal(press.active, true);
  fire();
  assert.equal(calls.trigger.length, 1);
});

test("提前松手取消长按", () => {
  const { press, calls, fire } = setup();
  press.start(1, 100, 200);
  press.release(1);
  fire();
  assert.deepEqual(calls.trigger, []);
  assert.equal(calls.cancel.length, 1);
});

test("其他指针的移动与松手不影响当前长按", () => {
  const { press, calls, fire } = setup();
  press.start(1, 100, 200);
  press.move(2, 500, 500);
  press.release(2);
  assert.equal(press.active, true);
  fire();
  assert.equal(calls.trigger.length, 1);
});

test("第二根手指按下会取消第一根的长按（捏合缩放场景）", () => {
  const { press, calls, fire } = setup();
  press.start(1, 100, 200);
  press.start(2, 300, 400);
  fire();
  assert.deepEqual(calls.cancel, [[100, 200]]);
  assert.deepEqual(calls.trigger, [[300, 400]]);
});