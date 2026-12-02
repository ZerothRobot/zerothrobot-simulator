// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    用 robot-policy-onnx 契约包（supermimic-cuboi-mini3-seed0）自带的 golden 向量，
 *    校验 Bridge/Mini3 适配的观测装配、参考目标布局与推理输出。
 *    向量由 scripts/export-mini3-fixtures.py 从 policy-package/tests/*.npz 导出。
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import * as ort from "onnxruntime-web";

import { appendBridgeHistory, buildBridgeGoal, buildBridgeObservation, formatBridgeHistory, initializeBridgeHistory, BRIDGE_GOAL_SIZE, BRIDGE_HISTORY_LENGTH, BRIDGE_OBSERVATION_SIZE } from "../src/simulator/bridge.js";
import { policies, robots } from "../src/simulator/config.js";

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;

const FIXTURES = new URL("./fixtures/mini3/", import.meta.url);
const POLICY = new URL("../public/policies/bridge/tracking/bridge-cuboi.onnx", import.meta.url);

// 契约 onnx_contract.yaml 的 joint_sets.policy_joints 顺序。
const CONTRACT_JOINTS = [
  "left_hip_pitch_joint", "left_hip_roll_joint", "left_hip_yaw_joint", "left_knee_pitch_joint", "left_ankle_pitch_joint", "left_ankle_roll_joint",
  "right_hip_pitch_joint", "right_hip_roll_joint", "right_hip_yaw_joint", "right_knee_pitch_joint", "right_ankle_pitch_joint", "right_ankle_roll_joint",
  "waist_yaw_joint", "left_shoulder_pitch_joint", "left_shoulder_roll_joint", "left_shoulder_yaw_joint", "left_elbow_pitch_joint",
  "right_shoulder_pitch_joint", "right_shoulder_roll_joint", "right_shoulder_yaw_joint", "right_elbow_pitch_joint",
];

// obs_hist 的块顺序与每帧宽度，对应契约 graphs.policy.inputs[obs_hist].features。
const OBS_BLOCKS = [
  ["joint_position", 21], ["joint_velocity", 21], ["base_angular_velocity", 3], ["gravity_direction", 3], ["previous_action", 21],
];

// goal 的块顺序与每帧宽度，对应契约 graphs.policy.inputs[goal].features（stride 52）。
const GOAL_BLOCKS = [
  ["reference_relative_joint_position", 21], ["reference_joint_velocity", 21], ["reference_gravity", 3],
  ["reference_angular_velocity", 3], ["reference_linear_velocity", 3], ["reference_height", 1],
];

// 容差由契约包的 onnx_contract.yaml 声明（tests[].tolerance），经导出脚本写入 fixture；
// 这里不硬编码数值，避免仓库与包内声明漂移。
function toleranceOf(fixture) {
  const tolerance = fixture.tolerance ?? {};
  assert.ok(
    Number.isFinite(tolerance.absolute) && Number.isFinite(tolerance.relative),
    "fixture 必须记录契约声明的 absolute/relative 容差",
  );
  return tolerance;
}

/** 契约按 atol + rtol × |expected| 判定；返回超出允许值的倍数（≤ 1 为通过）。 */
function excess(actual, expected, tolerance) {
  const allowed = tolerance.absolute + tolerance.relative * Math.abs(expected);
  return Math.abs(actual - expected) / allowed;
}

function decode(entry) {
  const buffer = Buffer.from(entry.data, "base64");
  const values = new Float32Array(buffer.length / 4);
  for (let index = 0; index < values.length; index += 1) values[index] = buffer.readFloatLE(index * 4);
  assert.equal(values.length, entry.shape[0] * entry.shape[1], "fixture 形状与数据长度不一致");
  return { values, rows: entry.shape[0], columns: entry.shape[1] };
}

function loadCase(name) {
  const raw = JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES), "utf8"));
  const groups = {};
  for (const group of ["obs", "goal", "expected"]) {
    groups[group] = Object.fromEntries(Object.entries(raw[group]).map(([key, entry]) => [key, decode(entry)]));
  }
  return { ...raw, ...groups };
}

function rowOf(block, tick) {
  return block.values.subarray(tick * block.columns, (tick + 1) * block.columns);
}

/** 取每个 tick 最新一帧（时间偏移 0）的切片。 */
function newestFrame(block, tick, width) {
  const row = rowOf(block, tick);
  return row.subarray(row.length - width, row.length);
}

const cases = ["reset20", "turning22", "boundary22"];

test("Bridge 配置与契约声明的关节顺序、动作缩放、默认位姿一致", () => {
  const policy = policies.bridgeCuboi;
  assert.deepEqual(robots.bridge.jointNames, CONTRACT_JOINTS);
  assert.equal(policy.inputSize, BRIDGE_OBSERVATION_SIZE);
  assert.equal(policy.historyLength, BRIDGE_HISTORY_LENGTH);
  assert.equal(policy.goalSize, BRIDGE_GOAL_SIZE);
  assert.equal(policy.mode, "bridge");
  assert.ok(policy.actionScale.every((scale) => Math.abs(scale - .25) < 1e-9), "契约 outputs.transforms.scale 为 0.25");
  assert.deepEqual(
    Array.from(policy.defaultPose),
    [-.2, 0, 0, .4, -.2, 0, -.2, 0, 0, .4, -.2, 0, 0, 0, .25, 0, 1, 0, -.25, 0, 1],
    "契约 outputs.transforms.offset 即 default_position",
  );
});

test("Bridge 策略文件与契约包登记的 policy 哈希一致", () => {
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", FIXTURES), "utf8"));
  const actual = createHash("sha256").update(readFileSync(POLICY)).digest("hex");
  assert.equal(actual, manifest.policy_sha256);
  assert.equal(manifest.contract, "robot-policy-onnx");
});

test("Bridge 当前发布的是 int8 版本，且与其 sidecar 记录一致", () => {
  const policy = policies.bridgeCuboi;
  assert.equal(policy.file, "/policies/bridge/tracking/bridge-cuboi-int8.onnx", "演示版本应指向 int8 量化图");
  const model = readFileSync(new URL(`../public${policy.file}`, import.meta.url));
  const sidecar = JSON.parse(readFileSync(new URL(`../public${policy.file}.json`, import.meta.url), "utf8"));
  assert.equal(createHash("sha256").update(model).digest("hex"), sidecar.sha256, "sidecar 哈希与文件不符");
  assert.equal(sidecar.quantization.scheme, "int8-dynamic");
  // 量化源必须仍然是契约验证过的那颗 fp32 图。
  assert.equal(createHash("sha256").update(readFileSync(POLICY)).digest("hex"), sidecar.source_sha256);
  assert.deepEqual(sidecar.input.shape, [1, 690]);
  assert.deepEqual(sidecar.goal.shape, [1, 520]);
  assert.deepEqual(sidecar.output.shape, [1, 21]);
});


for (const name of cases) {
  test(`${name}：观测历史装配与契约 golden 向量逐帧一致`, () => {
    const fixture = loadCase(name);
    const defaultPose = Array.from(policies.bridgeCuboi.defaultPose);
    const history = new Float32Array(BRIDGE_HISTORY_LENGTH * BRIDGE_OBSERVATION_SIZE);
    const tolerance = toleranceOf(fixture);
    let worst = 0;

    for (let tick = 0; tick < fixture.ticks; tick += 1) {
      const [jointPosition, jointVelocity, angularVelocity, gravity, action] = OBS_BLOCKS.map(([key, width]) => newestFrame(fixture.obs[key], tick, width));
      const frame = buildBridgeObservation({
        // 契约把关节位置声明为相对 default_position，这里还原成绝对角再交给装配函数。
        jointPosition: Array.from(jointPosition, (value, index) => value + defaultPose[index]),
        jointVelocity: Array.from(jointVelocity),
        angularVelocity: Array.from(angularVelocity),
        projectedGravity: Array.from(gravity),
        action: Array.from(action),
        defaultPose,
      });
      if (tick === 0) initializeBridgeHistory(history, frame);
      else appendBridgeHistory(history, frame);

      const packed = formatBridgeHistory(history);
      let offset = 0;
      for (const [key, width] of OBS_BLOCKS) {
        const expected = rowOf(fixture.obs[key], tick);
        assert.equal(expected.length, BRIDGE_HISTORY_LENGTH * width);
        for (let index = 0; index < expected.length; index += 1) {
          worst = Math.max(worst, excess(packed[offset + index], expected[index], tolerance));
        }
        offset += expected.length;
      }
      assert.equal(offset, BRIDGE_OBSERVATION_SIZE * BRIDGE_HISTORY_LENGTH);
    }

    assert.ok(worst <= 1, `${name} 观测超出契约容差 ${worst.toFixed(3)} 倍`);
  });
}

test("reset20：重置语义为首帧铺满历史、上一步动作为零", () => {
  const fixture = loadCase("reset20");
  const first = rowOf(fixture.obs.joint_position, 0);
  for (let frame = 1; frame < BRIDGE_HISTORY_LENGTH; frame += 1) {
    const slice = first.subarray(frame * 21, (frame + 1) * 21);
    assert.deepEqual(Array.from(slice), Array.from(first.subarray(0, 21)), `第 ${frame} 帧应等于首帧（repeat_first_sample）`);
  }
  // previous_action 的时间偏移是 -10..-1，重置后所有不可得的动作补零。
  const actions = rowOf(fixture.obs.previous_action, 0);
  assert.ok(actions.every((value) => value === 0), "重置首帧的 previous_action 必须全为零");
});

test("Bridge 静态参考目标只填参考重力和根部高度，其余为零", () => {
  const goal = buildBridgeGoal(robots.bridge.height);
  assert.equal(goal.length, BRIDGE_GOAL_SIZE);
  const allowed = new Set([42, 43, 44, 51]);
  for (let frame = 0; frame < 10; frame += 1) {
    const offset = frame * 52;
    for (let index = 0; index < 52; index += 1) {
      if (!allowed.has(index)) assert.equal(goal[offset + index], 0, `帧 ${frame} 偏移 ${index} 应为零`);
    }
    assert.deepEqual(Array.from(goal.slice(offset + 42, offset + 45)), [0, 0, -1]);
    assert.ok(Math.abs(goal[offset + 51] - robots.bridge.height) < 1e-7);
  }
});

test("Bridge 推理链路：观测 + 参考目标 → raw_action → 关节目标与 golden 输出一致", async () => {
  const session = await ort.InferenceSession.create(readFileSync(POLICY));
  assert.deepEqual(session.inputMetadata.map((input) => [input.name, input.shape]), [["obs_hist", [1, 690]], ["goal", [1, 520]]]);
  assert.deepEqual(session.outputMetadata.map((output) => [output.name, output.shape]), [["raw_action", [1, 21]]]);

  const defaultPose = Array.from(policies.bridgeCuboi.defaultPose);
  const actionScale = Array.from(policies.bridgeCuboi.actionScale);

  for (const name of cases) {
    const fixture = loadCase(name);
    const history = new Float32Array(BRIDGE_HISTORY_LENGTH * BRIDGE_OBSERVATION_SIZE);
    const tolerance = toleranceOf(fixture);
    let worst = 0;

    for (let tick = 0; tick < fixture.ticks; tick += 1) {
      const [jointPosition, jointVelocity, angularVelocity, gravity, action] = OBS_BLOCKS.map(([key, width]) => newestFrame(fixture.obs[key], tick, width));
      const frame = buildBridgeObservation({
        jointPosition: Array.from(jointPosition, (value, index) => value + defaultPose[index]),
        jointVelocity: Array.from(jointVelocity),
        angularVelocity: Array.from(angularVelocity),
        projectedGravity: Array.from(gravity),
        action: Array.from(action),
        defaultPose,
      });
      if (tick === 0) initializeBridgeHistory(history, frame);
      else appendBridgeHistory(history, frame);

      const feeds = {
        obs_hist: new ort.Tensor("float32", formatBridgeHistory(history), [1, 690]),
        // 参考目标是运行期外部输入：这里按契约 stride 52 从 golden 向量逐帧还原。
        goal: new ort.Tensor("float32", assembleGoal(fixture, tick), [1, 520]),
      };
      const output = await session.run(feeds);
      Object.values(feeds).forEach((tensor) => tensor.dispose());
      const raw = output[session.outputNames[0]].data;
      output[session.outputNames[0]].dispose();

      const expected = rowOf(fixture.expected.joint_position_target, tick);
      for (let joint = 0; joint < 21; joint += 1) {
        const target = defaultPose[joint] + raw[joint] * actionScale[joint];
        worst = Math.max(worst, excess(target, expected[joint], tolerance));
      }
    }

    assert.ok(worst <= 1, `${name} 关节目标超出契约容差 ${worst.toFixed(3)} 倍`);
  }
});

function assembleGoal(fixture, tick) {
  const goal = new Float32Array(BRIDGE_GOAL_SIZE);
  for (let frame = 0; frame < 10; frame += 1) {
    let offset = frame * 52;
    for (const [key, width] of GOAL_BLOCKS) {
      const row = rowOf(fixture.goal[key], tick);
      goal.set(row.subarray(frame * width, (frame + 1) * width), offset);
      offset += width;
    }
    assert.equal(offset, (frame + 1) * 52);
  }
  return goal;
}
