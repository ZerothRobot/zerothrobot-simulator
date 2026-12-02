// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    SuperMimic Origo 策略 int8 动态量化与 fp32 原图的闭环行为等价性回归测试。
 *    用完整 MuJoCo WASM 物理 + 项目装配函数（supermimic.js）逐 tick 跑四段重定向样例，
 *    断言 int8 不引入意外摔倒、关节/高度跟踪与 fp32 同量级、闭环分歧有界。
 *    这是"维持 int8、不做混合精度"结论的自动化证据。
 *
 *    较重（约 1 分钟），独立运行：npm run test:quantization，不进默认 npm test。
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import test from "node:test";

import loadMujoco from "@mujoco/mujoco";
import * as ort from "onnxruntime-web";
import * as THREE from "three";

import { policies, robots } from "../../src/simulator/config.js";
import { stripVisualMeshes } from "../../src/simulator/physics-xml.js";
import { buildSuperMimicGoal, buildSuperMimicObservation, motionFrame, parseMotionCatalog } from "../../src/simulator/supermimic.js";

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;

const mujoco = await loadMujoco({
  locateFile: (file) => `node_modules/@mujoco/mujoco/${file}`,
  print: () => {},
  printErr: () => {},
});

// 复刻 main.js：剥离视觉 geom 后注入平地碰撞盒。origo 碰撞全为primitive，无需 STL。
const rawXml = readFileSync("public/robot/origo/origo.xml", "utf8");
const { xml, physicsMeshFiles } = stripVisualMeshes(rawXml);
assert.deepEqual(physicsMeshFiles, [], "origo 物理不应依赖 STL");
const ground = '<geom name="simulator_terrain_0" type="box" pos="0 0 -0.08" size="10 8 0.08" euler="0 0 0" rgba="0 0 0 0" friction="0.9 0.1 0.1" solref="0.02 1" solimp="0.9 0.95 0.001" contype="1" conaffinity="1"/>';
const model = mujoco.MjModel.from_xml_string(xml.replace("</worldbody>", ground + "</worldbody>"), new mujoco.MjVFS());
const data = new mujoco.MjData(model);

const P = policies.origoSuperMimic;
const jointNames = robots.origo.jointNames;
const N = jointNames.length;
const qadr = jointNames.map((name) => model.jnt(name).qposadr);
const dadr = jointNames.map((name) => model.jnt(name).dofadr);
const aids = robots.origo.actuatorNames.map((name) => model.actuator(name).id);
const baseId = model.body("base_link").id;

const catalog = parseMotionCatalog(gunzipSync(readFileSync("public/motions/origo/tracking/origo-supermimic-samples.json.gz")).toString("utf8"));
const POLICY_DIR = "public/policies/origo/tracking/";
const sessions = {
  fp32: await ort.InferenceSession.create(new Uint8Array(readFileSync(POLICY_DIR + "origo-supermimic.onnx")), { executionProviders: ["wasm"] }),
  int8: await ort.InferenceSession.create(new Uint8Array(readFileSync(POLICY_DIR + "origo-supermimic-int8.onnx")), { executionProviders: ["wasm"] }),
};

const action = new Float32Array(N);
const history = [];

function reset(clip) {
  mujoco.mj_resetData(model, data);
  const f0 = motionFrame(clip, 0);
  for (let i = 0; i < 7; i += 1) data.qpos[i] = f0[i];
  data.qvel.fill(0);
  for (let i = 0; i < 3; i += 1) data.qvel[i] = f0[7 + i];
  const q = new THREE.Quaternion(f0[4], f0[5], f0[6], f0[3]);
  const w = new THREE.Vector3(f0[10], f0[11], f0[12]).applyQuaternion(q.clone().invert());
  data.qvel[3] = w.x; data.qvel[4] = w.y; data.qvel[5] = w.z;
  for (let i = 0; i < N; i += 1) { data.qpos[qadr[i]] = f0[13 + i]; data.qvel[dadr[i]] = f0[34 + i]; }
  data.ctrl.fill(0);
  action.fill(0);
  history.length = 0;
  mujoco.mj_forward(model, data);
}

function applyControl() {
  for (let i = 0; i < N; i += 1) {
    const target = P.defaultPose[i] + action[i] * P.actionScale[i];
    const torque = P.kp[i] * (target - data.qpos[qadr[i]]) - P.kd[i] * data.qvel[dadr[i]];
    data.ctrl[aids[i]] = Math.max(-P.effort[i], Math.min(P.effort[i], torque));
  }
}

const gravityLocalZ = (q) => new THREE.Vector3(0, 0, -1)
  .applyQuaternion(new THREE.Quaternion(q[1], q[2], q[3], q[0]).clone().invert()).z;

async function runClip(session, clip, record = false) {
  reset(clip);
  const T = clip.frames;
  const rec = record ? { obs: new Float32Array(T * 750), goal: new Float32Array(T * 570), actions: new Float32Array(T * N), joints: new Float32Array(T * N), heights: new Float32Array(T) } : null;
  let jointSq = 0, heightSq = 0, tiltRun = 0, firstFall = -1, fell = false;
  for (let t = 0; t < T; t += 1) {
    const jp = new Array(N), jv = new Array(N);
    for (let i = 0; i < N; i += 1) { jp[i] = data.qpos[qadr[i]]; jv[i] = data.qvel[dadr[i]]; }
    const frame = buildSuperMimicObservation({
      jointPosition: jp, jointVelocity: jv, defaultPose: P.defaultPose,
      rootQuaternion: [data.qpos[3], data.qpos[4], data.qpos[5], data.qpos[6]],
      rootAngularVelocity: [data.cvel[baseId * 6], data.cvel[baseId * 6 + 1], data.cvel[baseId * 6 + 2]],
      previousAction: action,
      referenceQuaternion: motionFrame(clip, t).subarray(3, 7),
    });
    if (history.length === 0) { for (let i = 0; i < 10; i += 1) history.push(frame.slice()); }
    else { history.push(frame); if (history.length > 10) history.shift(); }
    const obs = new Float32Array(750);
    history.forEach((h, i) => obs.set(h, i * 75));
    const goal = buildSuperMimicGoal(clip, t, 10);
    const out = await session.run({ obs_hist: new ort.Tensor("float32", obs, [1, 10, 75]), goal: new ort.Tensor("float32", goal, [1, 570]) });
    action.set(out.actions.data);
    for (let s = 0; s < 4; s += 1) { applyControl(); mujoco.mj_step(model, data); }

    const ref = motionFrame(clip, t);
    for (let i = 0; i < N; i += 1) { const e = data.qpos[qadr[i]] - ref[13 + i]; jointSq += e * e; }
    const he = data.qpos[2] - ref[2]; heightSq += he * he;
    if (gravityLocalZ([data.qpos[3], data.qpos[4], data.qpos[5], data.qpos[6]]) > -0.5) {
      tiltRun += 1; if (tiltRun >= 25 && !fell) { fell = true; firstFall = t - 24; }
    } else tiltRun = 0;
    if (rec) {
      rec.obs.set(obs, t * 750); rec.goal.set(goal, t * 570); rec.actions.set(action, t * N);
      for (let i = 0; i < N; i += 1) rec.joints[t * N + i] = data.qpos[qadr[i]];
      rec.heights[t] = data.qpos[2];
    }
  }
  return {
    jointTrackRmsDeg: Math.sqrt(jointSq / (T * N)) * 180 / Math.PI,
    heightTrackRmsMm: Math.sqrt(heightSq / T) * 1000,
    fell, firstFallTick: firstFall, rec,
  };
}

// 顶层跑一次闭环，测试只做断言，避免重复仿真。
const closed = {};
for (const clip of catalog.clips) {
  const fp32 = await runClip(sessions.fp32, clip, true);
  const int8 = await runClip(sessions.int8, clip, true);
  let divSq = 0, hdivSq = 0;
  for (let i = 0; i < fp32.rec.joints.length; i += 1) { const d = fp32.rec.joints[i] - int8.rec.joints[i]; divSq += d * d; }
  for (let t = 0; t < clip.frames; t += 1) { const d = fp32.rec.heights[t] - int8.rec.heights[t]; hdivSq += d * d; }
  closed[clip.id] = {
    fp32, int8,
    divergenceJointRmsDeg: Math.sqrt(divSq / fp32.rec.joints.length) * 180 / Math.PI,
    divergenceHeightRmsMm: Math.sqrt(hdivSq / clip.frames) * 1000,
  };
}

// 开环回放：fp32 闭环录制的真实 obs/goal 喂 int8，隔离量化误差（仅 walk 作 sanity 界）。
const walk = closed["walk1_subject1"];
let jtSq = 0, jtMax = 0, cnt = 0;
for (let t = 0; t < catalog.clips[0].frames; t += 1) {
  const obs = walk.fp32.rec.obs.subarray(t * 750, (t + 1) * 750);
  const goal = walk.fp32.rec.goal.subarray(t * 570, (t + 1) * 570);
  const out = await sessions.int8.run({ obs_hist: new ort.Tensor("float32", obs, [1, 10, 75]), goal: new ort.Tensor("float32", goal, [1, 570]) });
  const a8 = out.actions.data, a32 = walk.fp32.rec.actions.subarray(t * N, (t + 1) * N);
  for (let i = 0; i < N; i += 1) {
    const jd = Math.abs((a8[i] - a32[i]) * P.actionScale[i]) * 180 / Math.PI;
    jtSq += jd * jd; jtMax = Math.max(jtMax, jd); cnt += 1;
  }
}
const openLoopJointTargetRmsDeg = Math.sqrt(jtSq / cnt);
const openLoopJointTargetMaxDeg = jtMax;

for (const clip of catalog.clips) {
  const { fp32, int8, divergenceJointRmsDeg, divergenceHeightRmsMm } = closed[clip.id];
  const intentionalFall = clip.id === "fallAndGetUp3_subject1";

  test(`${clip.id}：int8 与 fp32 摔倒行为一致`, () => {
    assert.equal(int8.fell, fp32.fell, `int8 摔倒状态应与 fp32 一致（fp32=${fp32.fell}@${fp32.firstFallTick}, int8=${int8.fell}@${int8.firstFallTick}）`);
    if (intentionalFall) {
      assert.ok(fp32.fell && int8.fell, "跌倒起身片段应复现内置跌倒");
      assert.ok(Math.abs(int8.firstFallTick - fp32.firstFallTick) <= 10, `跌倒时机应接近（fp32@${fp32.firstFallTick} int8@${int8.firstFallTick}）`);
    } else {
      assert.ok(!fp32.fell && !int8.fell, `${clip.id} 不应摔倒`);
    }
  });

  test(`${clip.id}：int8 跟踪质量与 fp32 同量级`, () => {
    assert.ok(int8.jointTrackRmsDeg <= fp32.jointTrackRmsDeg + 1.0, `int8 关节跟踪 RMS ${int8.jointTrackRmsDeg.toFixed(2)}° 不应比 fp32 ${fp32.jointTrackRmsDeg.toFixed(2)}° 差超过 1°`);
    assert.ok(int8.heightTrackRmsMm <= fp32.heightTrackRmsMm + 2.0, `int8 高度跟踪 RMS ${int8.heightTrackRmsMm.toFixed(1)}mm 不应比 fp32 ${fp32.heightTrackRmsMm.toFixed(1)}mm 差超过 2mm`);
  });

  test(`${clip.id}：int8/fp32 闭环分歧有界`, () => {
    assert.ok(divergenceJointRmsDeg < 2.0, `闭环关节分歧 RMS ${divergenceJointRmsDeg.toFixed(2)}° 应 < 2°`);
    assert.ok(divergenceHeightRmsMm < 3.0, `闭环高度分歧 RMS ${divergenceHeightRmsMm.toFixed(1)}mm 应 < 3mm`);
  });
}

test("walk 开环回放：int8 关节目标量化误差有界", () => {
  assert.ok(openLoopJointTargetRmsDeg < 1.0, `开环关节目标 RMS ${openLoopJointTargetRmsDeg.toFixed(3)}° 应 < 1°`);
  assert.ok(openLoopJointTargetMaxDeg < 5.0, `开环关节目标峰值 ${openLoopJointTargetMaxDeg.toFixed(3)}° 应 < 5°`);
});