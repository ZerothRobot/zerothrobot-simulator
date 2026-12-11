// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    验证固定周期调度的时间基准、延迟补步和异步生命周期。
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createFixedStepLoop } from "../src/simulator/fixed-step-loop.js";

const settle = async () => { for (let index = 0; index < 8; index += 1) await Promise.resolve(); };

function fixture(step = () => {}, onError = () => {}, period = () => 20) {
  let time = 0, nextId = 0;
  const timers = new Map();
  const loop = createFixedStepLoop({
    step,
    onError,
    period,
    now: () => time,
    schedule: (callback, delay) => {
      const id = ++nextId;
      timers.set(id, { callback, at: time + delay });
      return id;
    },
    cancel: (id) => timers.delete(id),
  });
  async function advanceTo(target) {
    time = target;
    await settle();
    let callbacks = 0;
    while (true) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > time) break;
      assert.ok(callbacks++ < 1000, "Timer callbacks must remain bounded");
      timers.delete(next[0]);
      next[1].callback();
      await settle();
    }
  }
  return { loop, timers, advanceTo, setTime: (value) => { time = value; } };
}

test("未到截止时间不执行，提前唤醒后重新等待", async () => {
  let steps = 0;
  const f = fixture(() => { steps += 1; });
  f.loop.start();
  await settle();
  const [id, timer] = [...f.timers][0];
  f.timers.delete(id);
  f.setTime(19);
  timer.callback();
  await settle();
  assert.equal(steps, 0);
  assert.equal([...f.timers.values()][0].at, 20);
  await f.advanceTo(20);
  assert.equal(steps, 1);
  await f.loop.stop();
});

test("不同唤醒间隔与无渲染条件下每秒均执行 50 个策略步", async () => {
  for (const interval of [1000 / 144, 1000 / 60, 1000 / 30, 100, 1000]) {
    let steps = 0;
    const f = fixture(() => { steps += 1; });
    f.loop.start();
    for (let time = interval; time < 1000; time += interval) await f.advanceTo(time);
    await f.advanceTo(1000);
    assert.equal(steps, 50, `Wake interval: ${interval}`);
    assert.equal([...f.timers.values()][0].at, 1020);
    await f.loop.stop();
  }
});

test("分钟级停摆后重对时钟，不追补积压步数", async () => {
  let steps = 0;
  const f = fixture(() => { steps += 1; });
  f.loop.start();
  await f.advanceTo(20);
  assert.equal(steps, 1);
  await f.advanceTo(60000);
  assert.equal(steps, 2);
  assert.equal([...f.timers.values()][0].at, 60020);
  await f.loop.stop();
});

test("切换慢放周期后重对时钟，不冻结也不追补", async () => {
  let steps = 0;
  let periodMs = 20;
  const f = fixture(() => { steps += 1; }, () => {}, () => periodMs);
  f.loop.start();
  // 先按 1× 跑满 6 s（300 步）。
  for (let time = 20; time <= 6000; time += 20) await f.advanceTo(time);
  assert.equal(steps, 300);
  // 用户点慢放：周期 20 → 40 ms。旧的 1× 定时器到点后必须重对时钟，
  // 否则下一个截止时间会按旧原点算成 6020 + 301 × 40（冻结十几秒）。
  periodMs = 40;
  await f.advanceTo(6020);
  assert.equal(steps, 300, "切慢放的那一拍不补步");
  assert.equal([...f.timers.values()][0].at, 6060);
  await f.advanceTo(6060);
  assert.equal(steps, 301);
  await f.advanceTo(6100);
  assert.equal(steps, 302);
  // 切回 1×：立刻按 20 ms 继续，不追补慢放期间欠下的步数。
  periodMs = 20;
  await f.advanceTo(6140);
  assert.equal(steps, 302);
  assert.equal([...f.timers.values()][0].at, 6160);
  await f.advanceTo(6160);
  assert.equal(steps, 303);
  await f.loop.stop();
});

test("推理耗时不累加到后续截止时间", async () => {
  const f = fixture(() => { f.setTime(27); });
  f.loop.start();
  await f.advanceTo(20);
  assert.equal([...f.timers.values()][0].at, 40);
  await f.loop.stop();
});

test("异步推理串行执行，停止等待完成并使旧步骤失效", async () => {
  let finish, valid, steps = 0;
  const f = fixture(async (isCurrent) => {
    steps += 1;
    await new Promise((resolve) => { finish = resolve; });
    valid = isCurrent();
  });
  f.loop.start();
  await f.advanceTo(20);
  await f.advanceTo(200);
  assert.equal(steps, 1);
  assert.equal(f.timers.size, 0);
  let stopped = false;
  const stopping = f.loop.stop().then(() => { stopped = true; });
  await settle();
  assert.equal(stopped, false);
  finish();
  await stopping;
  assert.equal(valid, false);
  assert.equal(f.timers.size, 0);
});

test("快速停止恢复不并发推理，暂停时间不计入新运行", async () => {
  let finish, valid, steps = 0;
  const f = fixture(async (isCurrent) => {
    steps += 1;
    if (steps === 1) {
      await new Promise((resolve) => { finish = resolve; });
      valid = isCurrent();
    }
  });
  f.loop.start();
  await f.advanceTo(20);
  const stopping = f.loop.stop();
  f.setTime(1000);
  f.loop.start();
  f.loop.start();
  await settle();
  assert.equal(f.timers.size, 0);
  finish();
  await stopping;
  await settle();
  assert.equal(valid, false);
  assert.equal(f.timers.size, 1);
  await f.advanceTo(1019);
  assert.equal(steps, 1);
  await f.advanceTo(1020);
  assert.equal(steps, 2);
  await f.loop.stop();
});

test("停止取消尚未执行的任务，立即停止不残留启动任务", async () => {
  let steps = 0;
  const f = fixture(() => { steps += 1; });
  f.loop.start();
  await f.loop.stop();
  await f.advanceTo(1000);
  assert.equal(steps, 0);
  f.loop.start();
  await settle();
  assert.equal(f.timers.size, 1);
  await f.loop.stop();
  assert.equal(f.timers.size, 0);
});

test("策略步内重置后重新计时，不继承积压或额外递增步数", async () => {
  let steps = 0;
  const f = fixture(() => {
    steps += 1;
    if (steps === 1) f.loop.rebase();
  });
  f.loop.start();
  await f.advanceTo(1000);
  assert.equal(steps, 1);
  assert.equal([...f.timers.values()][0].at, 1020);
  await f.advanceTo(1020);
  assert.equal(steps, 2);
  await f.loop.stop();
});

test("推理异常停止调度，后续可以重新启动", async () => {
  const errors = [];
  let steps = 0;
  const f = fixture(() => { if (++steps === 1) throw new Error("Inference failed"); }, (error) => errors.push(error.message));
  f.loop.start();
  await f.advanceTo(20);
  assert.deepEqual(errors, ["Inference failed"]);
  assert.equal(f.timers.size, 0);
  f.loop.start();
  await f.advanceTo(40);
  assert.equal(steps, 2);
  await f.loop.stop();
});

test("旧推理在恢复后失败时不终止新运行", async () => {
  let fail, steps = 0;
  const errors = [];
  const f = fixture(async () => {
    steps += 1;
    if (steps === 1) await new Promise((resolve, reject) => { fail = reject; });
  }, (error) => errors.push(error.message));
  f.loop.start();
  await f.advanceTo(20);
  const stopping = f.loop.stop();
  f.loop.start();
  fail(new Error("Cancelled inference failed"));
  await stopping;
  await settle();
  await f.advanceTo(40);
  assert.equal(steps, 2);
  assert.deepEqual(errors, []);
  await f.loop.stop();
});

test("渲染相位在两步之间线性推进，停跑或落后时夹到 1", async () => {
  let steps = 0;
  const f = fixture(() => { steps += 1; });
  assert.equal(f.loop.phase(), 1, "没启动时直接用最新状态");
  f.loop.start();
  await settle();
  assert.equal(f.loop.phase(), 1, "第一步还没跑完");
  await f.advanceTo(20);
  assert.equal(steps, 1);
  f.setTime(25);
  assert.ok(Math.abs(f.loop.phase() - 0.25) < 1e-9);
  f.setTime(39);
  assert.ok(Math.abs(f.loop.phase() - 0.95) < 1e-9);
  await f.advanceTo(40);
  f.setTime(41);
  assert.ok(Math.abs(f.loop.phase() - 0.05) < 1e-9);
  // 定时器还没被唤醒、时钟已经走出去一大截：相位必须夹在 1，不能让画面去插值不存在的"下一步"。
  f.setTime(400);
  assert.equal(f.loop.phase(), 1);
  await f.loop.stop();
  assert.equal(f.loop.phase(), 1);
});

test("异步推理期间重新计时后保留新的第一个截止时间", async () => {
  let finish;
  const f = fixture(() => new Promise((resolve) => { finish = resolve; }));
  f.loop.start();
  await f.advanceTo(20);
  f.setTime(100);
  f.loop.rebase();
  finish();
  await settle();
  assert.equal([...f.timers.values()][0].at, 120);
  await f.loop.stop();
});
