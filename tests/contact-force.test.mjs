// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    接触力还原（contact-force.js）的单元测试 + 与真实 MuJoCo 的对账。
 *
 * 背景：
 *    @mujoco/mujoco 的 mj_contactForce 在当前绑定里返回全零，而物理透镜的足底力箭头依赖它。
 *    这里直接按锥类型从 efc_force 还原，并用"静置方块总法向力 = 体重"、
 *    "施加水平力后切向力与外力平衡"两个守恒律对账，确认公式与符号约定都正确。
 */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import loadMujoco from "@mujoco/mujoco";

import { CONE_PYRAMIDAL, contactForceInFrame } from "../src/simulator/contact-force.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wasmPath = path.join(projectRoot, "node_modules/@mujoco/mujoco/mujoco.wasm");

test("换算：无摩擦接触只取法向力", () => {
  const out = new Float64Array(6);
  contactForceInFrame([7, 1, 2], 0, 1, CONE_PYRAMIDAL, out);
  assert.deepEqual(Array.from(out), [7, 0, 0, 0, 0, 0]);
});

test("换算：棱锥锥（condim 3）4 行 → 法向 = Σ(f1+f2)，切向 = f1−f2", () => {
  const out = new Float64Array(6);
  // 两对：j=0 → (1.5, 0.5)，j=1 → (2, 1)
  contactForceInFrame([1.5, .5, 2, 1, 9, 9], 0, 3, CONE_PYRAMIDAL, out);
  assert.deepEqual(Array.from(out), [5, 1, 1, 0, 0, 0]);
});

test("换算：椭圆锥按行直接对应", () => {
  const out = new Float64Array(6);
  contactForceInFrame([4, 1, 2, 9], 0, 3, 1, out);
  assert.deepEqual(Array.from(out), [4, 1, 2, 0, 0, 0]);
});

test("换算：没进约束的接触（efc_address < 0）返回全零", () => {
  const out = new Float64Array(6);
  contactForceInFrame([1, 2, 3], -1, 3, CONE_PYRAMIDAL, out);
  assert.deepEqual(Array.from(out), [0, 0, 0, 0, 0, 0]);
  contactForceInFrame(null, 0, 3, CONE_PYRAMIDAL, out);
  assert.deepEqual(Array.from(out), [0, 0, 0, 0, 0, 0]);
});

test("对账：静置方块的总法向力 = 体重；施加水平力后切向力与外力平衡", async (t) => {
  const mujoco = await loadMujoco({ locateFile: (file) => (file === "mujoco.wasm" ? wasmPath : file) });
  const xml = `<mujoco>
    <option timestep="0.002" cone="pyramidal"><flag sleep="disable"/></option>
    <worldbody>
      <geom name="floor" type="plane" size="5 5 0.1" friction="1 0.005 0.0001"/>
      <body name="box" pos="0 0 0.5">
        <freejoint/>
        <geom name="box_geom" type="box" size="0.1 0.1 0.1" mass="2"/>
      </body>
    </worldbody>
  </mujoco>`;
  const model = mujoco.MjModel.from_xml_string(xml);
  const data = new mujoco.MjData(model);
  const bodyId = model.body("box").id;
  const base = bodyId * 6;
  const boxGeomId = 1;
  const force = new Float64Array(6);
  t.after(() => {
    data.free?.();
    model.free?.();
  });

  // 约定：frame 三行是法线/切向 1/切向 2，法线从 geom1 指向 geom2；
  // 机器人是 geom2 时力取 +，是 geom1 时取 −。这里方块是 geom2。
  const totalForceOnBox = (horizontalForce) => {
    mujoco.mj_resetData(model, data);
    data.qpos[2] = .5;
    for (let i = 0; i < 500; i += 1) {
      data.xfrc_applied[base] = horizontalForce;
      mujoco.mj_step(model, data);
    }
    const vector = data.contact;
    const total = [0, 0, 0];
    try {
      const count = Math.min(Number(data.ncon) || 0, vector.size());
      assert.ok(count > 0, "方块应该已经落地");
      for (let index = 0; index < count; index += 1) {
        const contact = vector.get(index);
        try {
          contactForceInFrame(data.efc_force, contact.efc_address, contact.dim, model.opt.cone, force);
          const frame = contact.frame;
          const sign = contact.geom2 === boxGeomId ? 1 : -1;
          for (let axis = 0; axis < 3; axis += 1) {
            total[axis] += sign * (force[0] * frame[axis] + force[1] * frame[3 + axis] + force[2] * frame[6 + axis]);
          }
        } finally {
          contact.delete?.();
        }
      }
    } finally {
      vector.delete?.();
    }
    return total;
  };

  const resting = totalForceOnBox(0);
  assert.ok(Math.abs(resting[0]) < 1e-6 && Math.abs(resting[1]) < 1e-6, `静置切向应≈0，实际 ${resting}`);
  assert.ok(Math.abs(resting[2] - 2 * 9.81) < 1e-3, `总法向力应≈体重 19.62，实际 ${resting[2]}`);

  const pushed = totalForceOnBox(5);
  assert.ok(Math.abs(pushed[0] + 5) < 1e-2, `切向反力应≈−5 N，实际 ${pushed[0]}`);
  assert.ok(Math.abs(pushed[2] - 2 * 9.81) < 1e-2, `总法向力应≈体重，实际 ${pushed[2]}`);
});
