// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    M1-EDU 动作跟踪契约的回归测试：配置与权重/资产的一致性、观测历史装配，
 *    以及一段无头闭环（MuJoCo WASM + onnxruntime-web，直接用应用自己的模块）。
 *
 *    闭环这一项是必须的：观测历史按"块优先"拼装，单帧起点写错时角速度/重力/上一拍动作
 *    三块会静默变成关节位置或零，教师强制探针（自己拼观测）查不出来，只有真闭环会摔。
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import test from "node:test";

import loadMujoco from "@mujoco/mujoco";
import * as ort from "onnxruntime-web";

import { m1EduJointNames, policies } from "../src/simulator/config.js";
import { stripVisualMeshes } from "../src/simulator/physics-xml.js";
import {
  M1_TRACK_ACTION_SCALE,
  M1_TRACK_DEFAULT_POSE,
  M1_TRACK_DEFAULT_POSE_MJCF,
  M1_TRACK_FUTURE,
  M1_TRACK_GOAL_FRAME,
  M1_TRACK_HISTORY,
  M1_TRACK_OBS_BLOCKS,
  M1_TRACK_OBS_FRAME,
  M1_TRACK_OBSERVATION_SIZE,
  M1_TRACK_POLICY_INDICES,
  M1_TRACK_POLICY_JOINT_NAMES,
  appendM1TrackHistory,
  buildM1TrackObservation,
  m1TrackGoal,
  m1TrackSpawn,
  parseM1Motion,
  seedM1TrackHistory,
  toM1TrackPolicyOrder,
} from "../src/simulator/m1-tracking.js";

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;

const policy = policies.m1EduTracking;
// 校验的必须是界面上真正加载的那份权重（int8 量化图），不是留在仓库里的 fp32 原件。
const POLICY_FILE = new URL(`../public${policy.file}`, import.meta.url);
const MOTION_DIR = new URL("../public/motions/m1/", import.meta.url);

// 独立于 m1-tracking.js 的参考实现：按权重图 decoder.scale 的分段直接铺。
const REFERENCE_FRAME_BLOCKS = [[0, 18], [18, 18], [36, 3], [39, 3], [42, 18]];
const REFERENCE_BLOCK_START = [0, 180, 360, 390, 420];
function referenceFlatten(frames) {
  const out = new Float32Array(M1_TRACK_OBSERVATION_SIZE);
  REFERENCE_FRAME_BLOCKS.forEach(([start, size], blockIndex) => {
    frames.forEach((frame, step) => out.set(frame.subarray(start, start + size), REFERENCE_BLOCK_START[blockIndex] + step * size));
  });
  return out;
}

test("契约常量自洽：置换是双射，默认角与动作缩放与配置一致", () => {
  assert.equal(M1_TRACK_POLICY_INDICES.length, 18);
  assert.equal(new Set(M1_TRACK_POLICY_INDICES).size, 18, "策略序 → MJCF 序必须是双射");
  assert.ok(M1_TRACK_POLICY_INDICES.every((index) => index >= 0 && index < 18));
  // 策略序关节名必须正好是 MJCF 关节名的一个排列。
  assert.deepEqual(
    [...M1_TRACK_POLICY_JOINT_NAMES].sort(),
    [...m1EduJointNames].sort(),
    "参考资产的关节名集合应与 MJCF 一致",
  );
  M1_TRACK_POLICY_INDICES.forEach((mjcf, order) => {
    assert.equal(M1_TRACK_POLICY_JOINT_NAMES[order], m1EduJointNames[mjcf], `策略序第 ${order} 位应对应 MJCF 第 ${mjcf} 位`);
  });
  assert.deepEqual(Array.from(toM1TrackPolicyOrder(M1_TRACK_DEFAULT_POSE_MJCF)), Array.from(M1_TRACK_DEFAULT_POSE));
  assert.equal(M1_TRACK_ACTION_SCALE, 0.5);
  assert.equal(M1_TRACK_OBSERVATION_SIZE, M1_TRACK_OBS_FRAME * M1_TRACK_HISTORY);
  assert.equal(M1_TRACK_OBS_FRAME, 60);
  assert.equal(M1_TRACK_GOAL_FRAME, 46);
  assert.equal(M1_TRACK_HISTORY, 10);
  assert.equal(M1_TRACK_FUTURE, 10);
});

test("策略配置使用训练默认角与 0.5 动作缩放（不是速度策略的那套）", () => {
  assert.equal(policy.mode, "m1EduTracking");
  assert.equal(policy.inputSize, 600);
  assert.equal(policy.goalSize, 460);
  assert.equal(policy.historyLength, 10);
  assert.equal(policy.absoluteAction, false);
  assert.deepEqual(Array.from(policy.defaultPose), Array.from(M1_TRACK_DEFAULT_POSE_MJCF));
  assert.ok(policy.actionScale.every((scale) => scale === M1_TRACK_ACTION_SCALE));
  // 速度策略的默认角肩 roll 为 0；跟踪策略必须是 ±0.1，混用会让手臂姿态整体偏。
  assert.equal(policy.defaultPose[m1EduJointNames.indexOf("left_arm_shoulder_roll_joint")], 0.1);
  assert.equal(policy.defaultPose[m1EduJointNames.indexOf("right_arm_shoulder_roll_joint")], -0.1);
});

test("动作清单与磁盘上的 v2 资产一一对应", () => {
  assert.ok(policy.motions.length >= 12);
  for (const motion of policy.motions) {
    const file = new URL(motion.file.replace("/motions/m1/", ""), MOTION_DIR);
    assert.ok(existsSync(file), `缺少动作资产 ${motion.file}`);
    const clip = parseM1Motion(gunzipSync(readFileSync(file)).toString("utf8"));
    assert.equal(clip.frames * M1_TRACK_GOAL_FRAME, clip.goal.length);
    assert.ok(Math.abs(clip.frames / clip.fps - motion.seconds) < 0.02, `${motion.id} 的 seconds 与帧数不符`);
  }
});

test("观测历史装配与独立参考实现逐字节一致（首帧铺满 + 滚动）", () => {
  const frame = Float32Array.from({ length: M1_TRACK_OBS_FRAME }, (_, index) => index + 1);
  const seeded = seedM1TrackHistory(new Float32Array(M1_TRACK_OBSERVATION_SIZE), frame);
  assert.deepEqual(Array.from(seeded), Array.from(referenceFlatten(Array.from({ length: M1_TRACK_HISTORY }, () => frame))));

  const rolling = new Float32Array(M1_TRACK_OBSERVATION_SIZE);
  const frames = Array.from({ length: M1_TRACK_HISTORY + 2 }, (_, step) => Float32Array.from({ length: M1_TRACK_OBS_FRAME }, (_, index) => step * 100 + index + 1));
  frames.forEach((sample, step) => { if (step === 0) seedM1TrackHistory(rolling, sample); else appendM1TrackHistory(rolling, sample); });
  assert.deepEqual(Array.from(rolling), Array.from(referenceFlatten(frames.slice(2))));
});

test("单帧观测：关节位置相对默认角，其余四块落在 18/36/39/42", () => {
  const frame = buildM1TrackObservation({
    jointPosition: Array.from({ length: 18 }, (_, index) => index + 1),
    jointVelocity: Array.from({ length: 18 }, (_, index) => 100 + index),
    angularVelocity: [1, 2, 3],
    projectedGravity: [4, 5, 6],
    action: Array.from({ length: 18 }, (_, index) => 200 + index),
    defaultPose: Array.from({ length: 18 }, () => 0.5),
  });
  assert.equal(frame.length, M1_TRACK_OBS_FRAME);
  for (let index = 0; index < 18; index += 1) assert.equal(frame[index], index + 0.5);
  assert.deepEqual(Array.from(frame.slice(18, 36)), Array.from({ length: 18 }, (_, index) => 100 + index));
  assert.deepEqual(Array.from(frame.slice(36, 39)), [1, 2, 3]);
  assert.deepEqual(Array.from(frame.slice(39, 42)), [4, 5, 6]);
  assert.deepEqual(Array.from(frame.slice(42, 60)), Array.from({ length: 18 }, (_, index) => 200 + index));
  // 块定义必须与单帧布局对得上（frameStart 才是单帧里的起点）。
  assert.deepEqual(M1_TRACK_OBS_BLOCKS.map((block) => block.frameStart), [0, 18, 36, 39, 42]);
  assert.deepEqual(M1_TRACK_OBS_BLOCKS.map((block) => block.start), [0, 180, 360, 390, 420]);
});

test("参考窗口：取 tick+1…tick+10，帧优先，越界保持末帧", () => {
  const frames = 4;
  const goal = new Float32Array(frames * M1_TRACK_GOAL_FRAME).map((_, index) => index);
  const motion = { frames, goal };
  const window = m1TrackGoal(motion, 0);
  assert.equal(window.length, 460);
  for (let step = 0; step < M1_TRACK_FUTURE; step += 1) {
    const from = Math.min(frames - 1, 1 + step) * M1_TRACK_GOAL_FRAME;
    assert.deepEqual(Array.from(window.subarray(step * M1_TRACK_GOAL_FRAME, (step + 1) * M1_TRACK_GOAL_FRAME)), Array.from(goal.subarray(from, from + M1_TRACK_GOAL_FRAME)));
  }
  const tail = m1TrackGoal(motion, frames - 1);
  assert.deepEqual(Array.from(tail.subarray(0, M1_TRACK_GOAL_FRAME)), Array.from(goal.subarray((frames - 1) * M1_TRACK_GOAL_FRAME)));
});

test("出生状态：首帧关节绝对角（MJCF 序）、首帧高度、只含倾斜的四元数", () => {
  const file = new URL("marking-time-l23-skeleton0.json.gz", MOTION_DIR);
  const motion = parseM1Motion(gunzipSync(readFileSync(file)).toString("utf8"));
  const start = m1TrackSpawn(motion);
  assert.equal(start.jointPosition.length, 18);
  assert.ok(Math.abs(start.height - motion.goal[45]) < 1e-9);
  const norm = Math.hypot(...start.quaternion);
  assert.ok(Math.abs(norm - 1) < 1e-6, "四元数必须归一");
  // 把世界重力旋到机体系，应还原参考首帧的重力投影。
  const [w, x, y, z] = start.quaternion;
  const gravity = [0, 0, -1];
  const ux = -x, uy = -y, uz = -z;
  const tx = 2 * (uy * gravity[2] - uz * gravity[1]);
  const ty = 2 * (uz * gravity[0] - ux * gravity[2]);
  const tz = 2 * (ux * gravity[1] - uy * gravity[0]);
  const body = [
    gravity[0] + w * tx + (uy * tz - uz * ty),
    gravity[1] + w * ty + (uz * tx - ux * tz),
    gravity[2] + w * tz + (ux * ty - uy * tx),
  ];
  // 资产把参考帧存成 5 位小数，g_z 的舍入会经 acos 放大到 g_xy 上（倾角 1.3° 时约 7e-5），
  // 所以这里只校验方向级的一致性（1e-3 ≈ 0.06° 倾角），符号或轴写反仍然会失败。
  for (let index = 0; index < 3; index += 1) assert.ok(Math.abs(body[index] - motion.goal[36 + index]) < 1e-3, `重力投影第 ${index} 位不符：${body[index]} vs ${motion.goal[36 + index]}`);
});

test("权重输入输出形状与契约一致", async () => {
  const session = await ort.InferenceSession.create(readFileSync(POLICY_FILE));
  assert.deepEqual(session.inputMetadata.map((input) => [input.name, input.shape]), [["obs_hist", [1, 600]], ["goal", [1, 460]]]);
  assert.deepEqual(session.outputMetadata.map((output) => [output.name, output.shape]), [["action", [1, 18]]]);
});

// ---------------------------------------------------------------- 无头闭环
async function createClosedLoop() {
  const mujoco = await loadMujoco({
    locateFile: (file) => `node_modules/@mujoco/mujoco/${file}`,
    print: () => {},
    printErr: () => {},
  });
  const stripped = stripVisualMeshes(readFileSync(new URL("../public/robot/m1_edu/m1_edu.xml", import.meta.url), "utf8"));
  const vfs = new mujoco.MjVFS();
  for (const file of stripped.physicsMeshFiles) {
    const path = new URL(`../public/robot/m1_edu/physics/${file}`, import.meta.url);
    if (existsSync(path)) vfs.addBuffer(file, new Uint8Array(readFileSync(path)));
  }
  // 与应用 terrainXml 一致：MuJoCo 无限平面，不再使用有限地面盒。
  const xml = stripped.xml.replace("</worldbody>", '<geom name="floor" type="plane" pos="0 0 0" size="0 0 0.01" friction="0.9 0.1 0.1" solref="0.02 1" solimp="0.9 0.95 0.001" contype="1" conaffinity="1" /></worldbody>');
  const model = mujoco.MjModel.from_xml_string(xml, vfs);
  const data = new mujoco.MjData(model);
  const jointAddresses = m1EduJointNames.map((name) => ({ qpos: model.jnt(name).qposadr, dof: model.jnt(name).dofadr }));
  const actuatorIds = m1EduJointNames.map((name) => model.actuator(name.replace(/_joint$/, "_joint_motor")).id);
  const baseId = model.body("base_link").id;
  const session = await ort.InferenceSession.create(readFileSync(POLICY_FILE));
  return { mujoco, model, data, jointAddresses, actuatorIds, baseId, session };
}

const rotateWorldToBody = ([vx, vy, vz], [w, x, y, z]) => {
  const ux = -x, uy = -y, uz = -z;
  const tx = 2 * (uy * vz - uz * vy);
  const ty = 2 * (uz * vx - ux * vz);
  const tz = 2 * (ux * vy - uy * vx);
  return [vx + w * tx + (uy * tz - uz * ty), vy + w * ty + (uz * tx - ux * tz), vz + w * tz + (ux * ty - uy * tx)];
};

async function runClosedLoop(rig, { clip, ticks }) {
  const { mujoco, model, data, jointAddresses, actuatorIds, baseId, session } = rig;
  const motion = parseM1Motion(gunzipSync(readFileSync(new URL(`${clip}.json.gz`, MOTION_DIR))).toString("utf8"));
  mujoco.mj_resetData(model, data);
  const start = m1TrackSpawn(motion);
  start.jointPosition.forEach((value, index) => { data.qpos[jointAddresses[index].qpos] = value; });
  data.qpos[2] = start.height + 0.02;
  [data.qpos[3], data.qpos[4], data.qpos[5], data.qpos[6]] = start.quaternion;
  mujoco.mj_forward(model, data);

  const history = new Float32Array(M1_TRACK_OBSERVATION_SIZE);
  let previousAction = new Float32Array(18);
  let jointSq = 0, samples = 0, heightErr = 0, tiltErr = 0;
  for (let tick = 0; tick < ticks; tick += 1) {
    const quaternion = [data.qpos[3], data.qpos[4], data.qpos[5], data.qpos[6]];
    const frame = buildM1TrackObservation({
      jointPosition: toM1TrackPolicyOrder(jointAddresses.map((address) => data.qpos[address.qpos])),
      jointVelocity: toM1TrackPolicyOrder(jointAddresses.map((address) => data.qvel[address.dof])),
      angularVelocity: rotateWorldToBody([data.cvel[baseId * 6], data.cvel[baseId * 6 + 1], data.cvel[baseId * 6 + 2]], quaternion),
      projectedGravity: rotateWorldToBody([0, 0, -1], quaternion),
      action: previousAction,
      defaultPose: M1_TRACK_DEFAULT_POSE,
    });
    if (tick === 0) seedM1TrackHistory(history, frame); else appendM1TrackHistory(history, frame);
    const goal = m1TrackGoal(motion, tick);
    const feeds = {
      obs_hist: new ort.Tensor("float32", history, [1, M1_TRACK_OBSERVATION_SIZE]),
      goal: new ort.Tensor("float32", goal, [1, goal.length]),
    };
    const output = await session.run(feeds);
    const action = Float32Array.from(output[session.outputNames[0]].data);
    Object.values(feeds).forEach((tensor) => tensor.dispose());
    output[session.outputNames[0]].dispose();
    previousAction = action;
    const target = Array.from(action, (value) => value * M1_TRACK_ACTION_SCALE);
    const mjcfTarget = new Array(18);
    M1_TRACK_POLICY_INDICES.forEach((mjcf, order) => { mjcfTarget[mjcf] = M1_TRACK_DEFAULT_POSE[order] + target[order]; });
    for (let substep = 0; substep < 10; substep += 1) {
      for (let index = 0; index < 18; index += 1) {
        const q = data.qpos[jointAddresses[index].qpos], qd = data.qvel[jointAddresses[index].dof];
        data.ctrl[actuatorIds[index]] = Math.max(-policy.effort[index], Math.min(policy.effort[index], policy.kp[index] * (mjcfTarget[index] - q) - policy.kd[index] * qd));
      }
      mujoco.mj_step(model, data);
    }
    const reference = motion.goal.subarray(Math.min(motion.frames - 1, tick + 1) * M1_TRACK_GOAL_FRAME, (Math.min(motion.frames - 1, tick + 1) + 1) * M1_TRACK_GOAL_FRAME);
    const joint = toM1TrackPolicyOrder(jointAddresses.map((address) => data.qpos[address.qpos]));
    const bodyGravity = rotateWorldToBody([0, 0, -1], [data.qpos[3], data.qpos[4], data.qpos[5], data.qpos[6]]);
    const tilt = Math.acos(Math.max(-1, Math.min(1, -bodyGravity[2]))) * 180 / Math.PI;
    const referenceTilt = Math.acos(Math.max(-1, Math.min(1, -reference[38]))) * 180 / Math.PI;
    if (tick >= 25) {
      for (let index = 0; index < 18; index += 1) jointSq += (joint[index] - reference[index] - M1_TRACK_DEFAULT_POSE[index]) ** 2;
      heightErr += Math.abs(data.qpos[2] - reference[45]);
      tiltErr += Math.abs(tilt - referenceTilt);
      samples += 1;
    }
    if (data.qpos[2] < reference[45] * 0.6 || tilt > 75) return { fell: true, tick, jointRms: Math.sqrt(jointSq / Math.max(1, samples * 18)), heightErr: heightErr / Math.max(1, samples), tiltErr: tiltErr / Math.max(1, samples) };
  }
  return { fell: false, tick: ticks, jointRms: Math.sqrt(jointSq / Math.max(1, samples * 18)), heightErr: heightErr / Math.max(1, samples), tiltErr: tiltErr / Math.max(1, samples) };
}

test("无头闭环：原地踏步与大笑 B 都能跟住参考，不摔", async () => {
  const rig = await createClosedLoop();
  for (const [clip, ticks] of [["marking-time-l23-skeleton0", 200], ["13-15-laugh-b", 200]]) {
    const result = await runClosedLoop(rig, { clip, ticks });
    assert.equal(result.fell, false, `${clip} 在第 ${result.tick} 拍摔倒`);
    assert.ok(result.jointRms < 0.2, `${clip} 关节 rms ${result.jointRms.toFixed(3)} 超出阈值`);
    assert.ok(result.heightErr < 0.02, `${clip} 机身高度误差 ${result.heightErr.toFixed(4)} 超出阈值`);
    assert.ok(result.tiltErr < 8, `${clip} 倾角误差 ${result.tiltErr.toFixed(2)}° 超出阈值`);
  }
});
