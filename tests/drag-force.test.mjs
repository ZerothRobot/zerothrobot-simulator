// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    拖拽施力换算（drag-force.js）的单元测试 + MuJoCo xfrc_applied 语义验证。
 *
 * 背景：
 *    拖拽从"松手踢一脚速度"改成"拖拽期间持续施力"后，力大小、作用点、力矩参考点都成了需要守住的约定。
 *    这里用真实 MuJoCo（WASM）确认：xfrc_applied 的后三维是绕连杆质心（xipos）的力矩，
 *    力矩参考点一旦被改错，抓头拽机器人会变成"推着走"。
 */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import loadMujoco from "@mujoco/mujoco";

import {
  arrowMaxFor, DRAG_ARROW_LIMIT, DRAG_FORCE_PER_WEIGHT, DRAG_GESTURE_PX, DRAG_MAX_SPEED, dragForce, dragRatio,
  leverLimitFor, MIN_LEVER, pointVelocity, robotMass, robotWeight, stabilityGuard, wrenchAt,
} from "../src/simulator/drag-force.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wasmPath = path.join(projectRoot, "node_modules/@mujoco/mujoco/mujoco.wasm");

test("箭头最大长度：按机身高度缩放，封顶 1.15 m、下限 0.3 m", () => {
  assert.equal(arrowMaxFor(1.2), 1.14); // 0.95 × 1.2
  assert.equal(arrowMaxFor(2), DRAG_ARROW_LIMIT); // 封顶
  assert.equal(arrowMaxFor(.2), .3); // 下限
  assert.equal(arrowMaxFor(0), DRAG_ARROW_LIMIT); // 量不到高度时用封顶值
  assert.equal(arrowMaxFor(Number.NaN), DRAG_ARROW_LIMIT);
});

test("力比例：只看屏幕拖拽距离，拉满 DRAG_GESTURE_PX 即封顶", () => {
  assert.equal(dragRatio(0), 0);
  assert.equal(dragRatio(-10), 0);
  assert.equal(dragRatio(Number.NaN), 0);
  assert.ok(Math.abs(dragRatio(DRAG_GESTURE_PX / 2) - .5) < 1e-12);
  assert.equal(dragRatio(DRAG_GESTURE_PX), 1);
  assert.equal(dragRatio(DRAG_GESTURE_PX * 4), 1);
});

test("拖拽力：按体重归一，方向为单位向量，比例封顶 1", () => {
  const out = { x: 0, y: 0, z: 0, ratio: 0 };
  const weight = 30; // N

  dragForce({ x: 1, y: 0, z: 0 }, .5, weight, out);
  assert.ok(Math.abs(out.ratio - .5) < 1e-12);
  assert.ok(Math.abs(out.x - .5 * DRAG_FORCE_PER_WEIGHT * weight) < 1e-9);
  assert.equal(out.y, 0);

  // 拉满：比例封顶
  dragForce({ x: 0, y: -1, z: 0 }, 1, weight, out);
  assert.equal(out.ratio, 1);
  assert.ok(Math.abs(out.y + DRAG_FORCE_PER_WEIGHT * weight) < 1e-9);

  // 零比例 / 未知体重：不施力
  dragForce({ x: 1, y: 0, z: 0 }, 0, weight, out);
  assert.equal(out.ratio, 0);
  assert.equal(out.x, 0);
  dragForce({ x: 1, y: 0, z: 0 }, 1, 0, out);
  assert.equal(out.ratio, 0);
});

test("拖拽力：按机器人标定的力度系数可以覆盖默认值", () => {
  const out = { x: 0, y: 0, z: 0, ratio: 0 };
  dragForce({ x: 1, y: 0, z: 0 }, 1, 10, out, { forcePerWeight: .5 });
  assert.ok(Math.abs(out.x - 5) < 1e-9);
  dragForce({ x: 1, y: 0, z: 0 }, 1, 10, out, { forcePerWeight: 0 });
  assert.equal(out.x, 0); // 系数为 0 视为"不施力"，而不是回退到默认
});

test("速度限幅：抓取点沿拖拽方向越快施力越小，到上限不再施力", () => {
  const out = { x: 0, y: 0, z: 0, ratio: 0 };
  const weight = 10;
  const full = DRAG_FORCE_PER_WEIGHT * weight;

  dragForce({ x: 1, y: 0, z: 0 }, 1, weight, out, { approachSpeed: 0 });
  assert.ok(Math.abs(out.x - full) < 1e-9);

  dragForce({ x: 1, y: 0, z: 0 }, 1, weight, out, { approachSpeed: DRAG_MAX_SPEED / 2 });
  assert.ok(Math.abs(out.x - full / 2) < 1e-9);

  dragForce({ x: 1, y: 0, z: 0 }, 1, weight, out, { approachSpeed: DRAG_MAX_SPEED });
  assert.equal(out.x, 0);
  dragForce({ x: 1, y: 0, z: 0 }, 1, weight, out, { approachSpeed: DRAG_MAX_SPEED * 3 });
  assert.equal(out.x, 0);

  // 反向运动（被拽回来）时全额施力
  dragForce({ x: 1, y: 0, z: 0 }, 1, weight, out, { approachSpeed: -2 });
  assert.ok(Math.abs(out.x - full) < 1e-9);
  assert.equal(out.limiter, 1);

  // out.limiter 暴露限幅系数，读数据此提示"限速中"
  dragForce({ x: 1, y: 0, z: 0 }, 1, weight, out, { approachSpeed: DRAG_MAX_SPEED * .75 });
  assert.ok(Math.abs(out.limiter - .25) < 1e-9);
  dragForce({ x: 1, y: 0, z: 0 }, 0, weight, out);
  assert.equal(out.limiter, 1);
});

test("抓取点速度 = 质心速度 + ω × (点 − 质心)", () => {
  const out = { x: 0, y: 0, z: 0 };
  // body 1：ω = (0, 2, 0)，质心速度 (1, 0, 0)；点在质心上方 0.5 m
  const cvel = [0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0];
  pointVelocity(cvel, 1, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: .5 }, out);
  // ω × r = (2·0.5, 0, 0)
  assert.deepEqual([out.x, out.y, out.z], [2, 0, 0]);
});

test("力矩 = (作用点 − 质心) × 力：作用点在质心时没有力矩", () => {
  const out = new Float64Array(6);
  const close = (actual, expected) => {
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < expected.length; i += 1) {
      assert.ok(Math.abs(actual[i] - expected[i]) < 1e-12, `分量 ${i}：实际 ${actual[i]}，期望 ${expected[i]}`);
    }
  };

  wrenchAt({ x: 6, y: 0, z: 0 }, { x: 0, y: 0, z: .2 }, { x: 0, y: 0, z: 0 }, out);
  close(Array.from(out), [6, 0, 0, 0, 1.2, 0]);

  // 在 +x 侧向上推：绕 y 轴的力矩为负（+x 侧抬起 = 绕 −y 转）
  wrenchAt({ x: 0, y: 0, z: 5 }, { x: .1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, out);
  close(Array.from(out), [0, 0, 5, 0, -.5, 0]);

  wrenchAt({ x: 2, y: 3, z: 4 }, { x: 1, y: 1, z: 1 }, { x: 1, y: 1, z: 1 }, out);
  close(Array.from(out), [2, 3, 4, 0, 0, 0]);
});

test("力臂封顶：抓取点离质心再远，力矩也只按上限算，方向不变", () => {
  const out = new Float64Array(6);
  const close = (actual, expected) => {
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < expected.length; i += 1) assert.ok(Math.abs(actual[i] - expected[i]) < 1e-9, `[${i}] ${actual[i]} ≠ ${expected[i]}`);
  };
  // 力臂 0.2 m、力 6 N：未封顶时力矩 1.2 N·m；封顶 0.05 m 后是 0.3 N·m，方向不变。
  wrenchAt({ x: 6, y: 0, z: 0 }, { x: 0, y: 0, z: .2 }, { x: 0, y: 0, z: 0 }, out, .05);
  close(Array.from(out), [6, 0, 0, 0, .3, 0]);
  // 力臂本来就在上限以内：不受影响
  wrenchAt({ x: 6, y: 0, z: 0 }, { x: 0, y: 0, z: .04 }, { x: 0, y: 0, z: 0 }, out, .05);
  close(Array.from(out), [6, 0, 0, 0, .24, 0]);
  // 力臂上限按机身高度给：0.275 m 的小机器人是 4.1 cm，0.4 m 的是 6 cm，量不到高度用下限 3 cm。
  assert.ok(Math.abs(leverLimitFor(.275) - .04125) < 1e-9);
  assert.ok(Math.abs(leverLimitFor(.4) - .06) < 1e-9);
  assert.equal(leverLimitFor(0), MIN_LEVER);
  assert.equal(leverLimitFor(Number.NaN), MIN_LEVER);
});

test("稳定性保护：竖直度越低收力越多，系数永远夹在 [0, 1]，倒地换用更大倍率", () => {
  const loose = { tiltFull: .995, tiltTaper: .93 };
  // 站直：全额
  assert.deepEqual(stabilityGuard(1, loose), { scale: 1, mode: 0 });
  assert.deepEqual(stabilityGuard(.995, loose), { scale: 1, mode: 0 });
  // 倾斜区间：线性收力
  const mid = stabilityGuard(.9625, loose);
  assert.equal(mid.mode, 1);
  assert.ok(Math.abs(mid.scale - .5) < 1e-12);
  // 关键：竖直度低于 tiltTaper 时系数不能变负——否则外力会被反向放大
  // （实测出现过 5.66×体重、146 N，把机器人直接甩出场外）。
  for (const upDot of [.93, .9, .8, .7, .51]) {
    const guarded = stabilityGuard(upDot, loose);
    assert.equal(guarded.mode, 1, `upDot=${upDot}`);
    assert.equal(guarded.scale, 0, `upDot=${upDot} 的系数应为 0`);
  }
  // 倒地：换用 fallenScale（× 当前力度系数）
  assert.deepEqual(stabilityGuard(.5, { ...loose, fallenScale: 4 }), { scale: 4, mode: 2 });
  assert.deepEqual(stabilityGuard(-.3, { ...loose, fallenScale: 4 }), { scale: 4, mode: 2 });
  // 阈值写反（full ≤ taper）：直接不施力，不做除法
  assert.deepEqual(stabilityGuard(.97, { tiltFull: .9, tiltTaper: .99 }), { scale: 0, mode: 1 });
  // 读不到竖直度：按全额处理，不引入异常
  assert.deepEqual(stabilityGuard(Number.NaN, loose), { scale: 1, mode: 0 });
});

test("MuJoCo 语义：xfrc_applied 的力矩参考点是连杆质心，拖拽力矩换算才成立", async (t) => {
  const mujoco = await loadMujoco({ locateFile: (file) => (file === "mujoco.wasm" ? wasmPath : file) });
  // 质心比 body 原点高 0.2 m：只有"力矩绕质心"才会产生角速度。
  const xml = `<mujoco>
    <option timestep="0.002"><flag sleep="disable"/></option>
    <worldbody>
      <body name="box" pos="0 0 1">
        <freejoint/>
        <geom type="box" pos="0 0 0.2" size="0.1 0.1 0.1" mass="2"/>
      </body>
    </worldbody>
  </mujoco>`;
  const model = mujoco.MjModel.from_xml_string(xml);
  const data = new mujoco.MjData(model);
  const bodyId = model.body("box").id;
  const base = bodyId * 6;
  const dt = model.opt.timestep;
  const inertiaY = model.body_inertia[bodyId * 3 + 1];

  t.after(() => {
    data.free?.();
    model.free?.();
  });

  // 1) 力 + 偏心力矩（等价于抓在质心上方 0.2 m 处水平拽）
  mujoco.mj_resetData(model, data);
  data.qpos[2] = 1;
  mujoco.mj_forward(model, data);
  const grabPoint = { x: data.xipos[bodyId * 3], y: data.xipos[bodyId * 3 + 1], z: data.xipos[bodyId * 3 + 2] + .2 };
  const com = { x: data.xipos[bodyId * 3], y: data.xipos[bodyId * 3 + 1], z: data.xipos[bodyId * 3 + 2] };
  const wrench = new Float64Array(6);
  wrenchAt({ x: 6, y: 0, z: 0 }, grabPoint, com, wrench);
  for (let i = 0; i < 6; i += 1) data.xfrc_applied[base + i] = wrench[i];
  mujoco.mj_step(model, data);
  const expectedWy = wrench[4] / inertiaY * dt;
  assert.ok(Math.abs(data.qvel[4] - expectedWy) < 1e-6, `wy=${data.qvel[4]} 期望 ${expectedWy}`);

  // 2) 只有力（作用在质心）：不该有角速度
  mujoco.mj_resetData(model, data);
  data.qpos[2] = 1;
  mujoco.mj_forward(model, data);
  data.xfrc_applied[base] = 6;
  mujoco.mj_step(model, data);
  assert.ok(Math.abs(data.qvel[0] - 6 / 2 * dt) < 1e-6);
  assert.ok(Math.abs(data.qvel[3]) < 1e-9 && Math.abs(data.qvel[4]) < 1e-9 && Math.abs(data.qvel[5]) < 1e-9);

  // 3) 速度限幅依赖 mj_comVel 填的 cvel：布局是「世界系角速度 + 世界系质心线速度」
  mujoco.mj_resetData(model, data);
  data.qpos[2] = 1;
  mujoco.mj_forward(model, data);
  for (let i = 0; i < 6; i += 1) data.xfrc_applied[base + i] = 0;
  data.xfrc_applied[base] = 6;
  data.xfrc_applied[base + 4] = 1.2;
  mujoco.mj_step(model, data);
  mujoco.mj_comVel(model, data);
  const cvel = data.cvel;
  const comPos = [data.xipos[bodyId * 3], data.xipos[bodyId * 3 + 1], data.xipos[bodyId * 3 + 2]];
  const originPos = [data.xpos[bodyId * 3], data.xpos[bodyId * 3 + 1], data.xpos[bodyId * 3 + 2]];
  // 自由关节：qvel[0..2] 是 body 原点的世界系线速度，qvel[3..5] 是机体系角速度（一步内转角极小，近似世界系）
  const omega = [data.qvel[3], data.qvel[4], data.qvel[5]];
  const r = [comPos[0] - originPos[0], comPos[1] - originPos[1], comPos[2] - originPos[2]];
  const expectedCom = [
    data.qvel[0] + (omega[1] * r[2] - omega[2] * r[1]),
    data.qvel[1] + (omega[2] * r[0] - omega[0] * r[2]),
    data.qvel[2] + (omega[0] * r[1] - omega[1] * r[0]),
  ];
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(Math.abs(cvel[base + axis] - omega[axis]) < 1e-4, `角速度分量 ${axis}：${cvel[base + axis]} vs ${omega[axis]}`);
    assert.ok(Math.abs(cvel[base + 3 + axis] - expectedCom[axis]) < 1e-4, `质心速度分量 ${axis}：${cvel[base + 3 + axis]} vs ${expectedCom[axis]}`);
  }
  // 抓取点在质心上方：速度应比质心多出 ω × r
  const velocity = { x: 0, y: 0, z: 0 };
  pointVelocity(cvel, bodyId, { x: comPos[0], y: comPos[1], z: comPos[2] }, { x: comPos[0], y: comPos[1], z: comPos[2] + .2 }, velocity);
  assert.ok(Math.abs(velocity.x - (expectedCom[0] + omega[1] * .2)) < 1e-4, `抓取点速度 ${velocity.x}`);
});

test("体重：排除 world 与足球（足球是独立 free body）", async (t) => {
  const mujoco = await loadMujoco({ locateFile: (file) => (file === "mujoco.wasm" ? wasmPath : file) });
  const xml = `<mujoco>
    <worldbody>
      <body name="robot" pos="0 0 1">
        <freejoint/>
        <geom type="sphere" size="0.1" mass="2"/>
        <body name="leg" pos="0 0 -0.2">
          <joint name="hip" type="hinge" axis="0 1 0"/>
          <geom type="sphere" size="0.05" mass="1"/>
        </body>
      </body>
      <body name="soccer_ball" pos="1 0 0.1">
        <freejoint/>
        <geom type="sphere" size="0.1" mass="0.45"/>
      </body>
    </worldbody>
  </mujoco>`;
  const model = mujoco.MjModel.from_xml_string(xml);
  t.after(() => model.free?.());

  assert.ok(Math.abs(robotMass(model) - 3) < 1e-9);
  assert.ok(Math.abs(robotWeight(model) - 3 * 9.81) < 1e-9);
  // 没有足球的模型：除 world 外全部计入
  assert.ok(Math.abs(robotMass(model, "no_such_ball") - 3.45) < 1e-9);
});
