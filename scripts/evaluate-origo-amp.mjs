// Roborigo AMP 原生 Web 物理/策略链路的固定指令闭环评测。
// 直接复用页面的 MuJoCo WASM、policy-runtime.js 和 ONNX，不走渲染或近似运动学。
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import loadMujoco from "@mujoco/mujoco";
import * as ort from "onnxruntime-web/wasm";
import * as THREE from "three";

import { policies, robots } from "../src/simulator/config.js";
import { stripVisualMeshes } from "../src/simulator/physics-xml.js";
import { createPolicyRuntime } from "../src/simulator/policy-runtime.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const POLICY_DT = 0.02;
const PHYSICS_STEPS = 4;
const WARMUP_SECONDS = 1;
const FALL_TILT = Math.PI / 3;
const FALL_HEIGHT = 0.18;

// scope=common 表示同时落在 91200 的训练指令包络内；extended 只用于测试旧模型的更宽配置范围。
const SCENARIOS = [
  { name: "stand", label: "静止站立", command: [0, 0, 0], seconds: 8, scope: "common" },
  { name: "forward_04", label: "前进 0.4", command: [0.4, 0, 0], seconds: 10, scope: "common" },
  { name: "forward_08", label: "前进 0.8", command: [0.8, 0, 0], seconds: 10, scope: "common" },
  { name: "backward_04", label: "后退 0.4", command: [-0.4, 0, 0], seconds: 10, scope: "common" },
  { name: "lateral_03", label: "左移 0.3", command: [0, 0.3, 0], seconds: 10, scope: "common" },
  { name: "lateral_06", label: "左移 0.6", command: [0, 0.6, 0], seconds: 10, scope: "common" },
  { name: "yaw_08", label: "左转 0.8", command: [0, 0, 0.8], seconds: 10, scope: "common" },
  { name: "diagonal", label: "斜向+转向", command: [0.6, 0.3, 0.5], seconds: 10, scope: "common" },
  { name: "combined_common_max", label: "共同范围组合上限", command: [0.8, 0.6, 0.8], seconds: 10, scope: "common" },
  { name: "forward_12", label: "前进 1.2（新模型训练外）", command: [1.2, 0, 0], seconds: 10, scope: "extended" },
  { name: "forward_15", label: "前进 1.5（新模型训练外）", command: [1.5, 0, 0], seconds: 10, scope: "extended" },
  { name: "yaw_12", label: "左转 1.2（新模型训练外）", command: [0, 0, 1.2], seconds: 10, scope: "extended" },
];

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const rms = (values) => values.length ? Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length) : null;
const round = (value) => value === null || !Number.isFinite(value) ? null : Number(value.toFixed(7));

function bodyLinearVelocity(qpos, qvel) {
  const [w, x, y, z] = [qpos[3], qpos[4], qpos[5], qpos[6]];
  const [vx, vy, vz] = [qvel[0], qvel[1], qvel[2]];
  const r00 = 1 - 2 * (y * y + z * z), r01 = 2 * (x * y - w * z), r02 = 2 * (x * z + w * y);
  const r10 = 2 * (x * y + w * z), r11 = 1 - 2 * (x * x + z * z), r12 = 2 * (y * z - w * x);
  const r20 = 2 * (x * z - w * y), r21 = 2 * (y * z + w * x), r22 = 1 - 2 * (x * x + y * y);
  return [
    r00 * vx + r10 * vy + r20 * vz,
    r01 * vx + r11 * vy + r21 * vz,
    r02 * vx + r12 * vy + r22 * vz,
  ];
}

function tiltRadians(qpos) {
  const [, , , , x, y] = qpos;
  return Math.acos(clamp(1 - 2 * (x * x + y * y), -1, 1));
}

function settleSpawnHeight(mujoco, model, data) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    mujoco.mj_forward(model, data);
    let groundContacts = 0;
    let deepest = 0;
    for (let index = 0; index < data.ncon; index += 1) {
      const contact = typeof data.contact.get === "function" ? data.contact.get(index) : data.contact[index];
      if (!contact) continue;
      if (model.geom_bodyid[contact.geom1] !== 0 && model.geom_bodyid[contact.geom2] !== 0) continue;
      groundContacts += 1;
      deepest = Math.min(deepest, contact.dist ?? 0);
    }
    if (groundContacts > 0) {
      if (deepest > -0.0008) break;
      data.qpos[2] += Math.min(-deepest + 0.0006, 0.02);
      continue;
    }
    if (data.qpos[2] - 0.002 < 0.02) break;
    data.qpos[2] -= 0.002;
  }
  mujoco.mj_forward(model, data);
  data.qvel.fill(0);
}

function summarize(scenario, samples, survivalSeconds, fell, finalState) {
  const commands = scenario.command;
  const xyErrors = samples.map((s) => Math.hypot(s.vx - commands[0], s.vy - commands[1]));
  const yawErrors = samples.map((s) => Math.abs(s.wz - commands[2]));
  const torques = samples.flatMap((s) => s.torque.map(Math.abs));
  const jointSpeeds = samples.flatMap((s) => s.dq);
  const jointAccelerations = samples.flatMap((s) => s.ddq);
  return {
    name: scenario.name,
    label: scenario.label,
    scope: scenario.scope,
    command: commands,
    requested_seconds: scenario.seconds,
    survival_seconds: round(survivalSeconds),
    completed: !fell,
    fell,
    settled_samples: samples.length,
    mean_xy_error_m_s: round(mean(xyErrors)),
    xy_rmse_m_s: round(rms(xyErrors)),
    mean_vx_abs_error_m_s: round(mean(samples.map((s) => Math.abs(s.vx - commands[0])))),
    mean_vy_abs_error_m_s: round(mean(samples.map((s) => Math.abs(s.vy - commands[1])))),
    mean_yaw_abs_error_rad_s: round(mean(yawErrors)),
    actual_vx_m_s: round(mean(samples.map((s) => s.vx))),
    actual_vy_m_s: round(mean(samples.map((s) => s.vy))),
    actual_yaw_rad_s: round(mean(samples.map((s) => s.wz))),
    mean_tilt_deg: round(mean(samples.map((s) => s.tilt * 180 / Math.PI))),
    max_tilt_deg: round((samples.length ? Math.max(...samples.map((s) => s.tilt)) : finalState.tilt) * 180 / Math.PI),
    mean_height_m: round(mean(samples.map((s) => s.height))),
    min_height_m: round(samples.length ? Math.min(...samples.map((s) => s.height)) : finalState.height),
    torque_rms_nm: round(rms(torques)),
    torque_peak_nm: round(torques.length ? Math.max(...torques) : null),
    joint_speed_rms_rad_s: round(rms(jointSpeeds)),
    joint_accel_rms_rad_s2: round(rms(jointAccelerations)),
    mean_abs_mechanical_power_w: round(mean(samples.map((s) => s.power))),
    distance_m: round(Math.hypot(finalState.x, finalState.y)),
    final: finalState,
  };
}

async function main() {
  const smoke = process.argv.includes("--smoke");
  const scenarios = smoke ? SCENARIOS.slice(0, 2).map((s) => ({ ...s, seconds: 2 })) : SCENARIOS;
  const policy = { ...policies.origoAmp };
  const robot = robots.origo;
  const policyPath = path.join(ROOT, "public", policy.file.replace(/^\//, ""));
  const policyBytes = await readFile(policyPath);
  const rawXml = await readFile(path.join(ROOT, "public", robot.scene.replace(/^\//, "")), "utf8");
  const physicsXml = stripVisualMeshes(rawXml).xml;
  // 与页面 terrainXml 的平底碰撞盒一致：顶面 z=0、friction 0.9、默认 solref/solimp。
  const floor = '<geom name="simulator_terrain_0" type="box" pos="0 0 -0.08" size="20 20 0.08" rgba="0 0 0 0" friction="0.9 0.1 0.1" solref="0.02 1" solimp="0.9 0.95 0.001" contype="1" conaffinity="1" />';
  const sceneXml = physicsXml.replace("<worldbody>", `<worldbody>${floor}`);

  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  const [mujoco, session] = await Promise.all([
    loadMujoco(),
    ort.InferenceSession.create(policyBytes, { executionProviders: ["wasm"] }),
  ]);
  const vfs = new mujoco.MjVFS();
  const model = mujoco.MjModel.from_xml_string(sceneXml, vfs);
  const data = new mujoco.MjData(model);
  const jointAddresses = robot.jointNames.map((name) => ({
    qpos: model.jnt(name).qposadr,
    dof: model.jnt(name).dofadr,
    ankle: /ankle/i.test(name),
  }));
  const actuatorAddresses = robot.actuatorNames.map((name) => model.actuator(name).id);
  const simulation = {
    action: new Float32Array(robot.jointNames.length),
    actionHistory: [],
    command: [0, 0, 0],
    origoHistory: [],
    m1EduHistory: new Float32Array(),
    bridgeHistory: new Float32Array(),
    supermimicHistory: [],
    bridgeWalkFrames: [],
    referenceFrame: 0,
    firstSuperMimicObservation: [],
    firstSuperMimicGoal: [],
    imuQueue: [],
    actionPrevious: new Float32Array(robot.jointNames.length),
  };
  const runtime = createPolicyRuntime({
    ort,
    THREE,
    getContext: () => ({ mujoco, model, data, jointAddresses, actuatorAddresses, simulation, activePolicy: policy, policySession: session }),
  });
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const inputMetadata = Array.isArray(session.inputMetadata) ? session.inputMetadata[0] : session.inputMetadata[inputName];
  const outputMetadata = Array.isArray(session.outputMetadata) ? session.outputMetadata[0] : session.outputMetadata[outputName];
  const inputDims = inputMetadata.dimensions ?? inputMetadata.shape;
  const outputDims = outputMetadata.dimensions ?? outputMetadata.shape;
  if (inputDims.at(-1) !== policy.inputSize || outputDims.at(-1) !== robot.jointNames.length) {
    throw new Error(`策略维度不匹配：input=${inputDims} output=${outputDims}`);
  }

  const results = [];
  for (const scenario of scenarios) {
    mujoco.mj_resetData(model, data);
    data.qpos[0] = 0;
    data.qpos[1] = 0;
    data.qpos[2] = robot.height;
    data.qpos[3] = 1;
    data.qpos[4] = data.qpos[5] = data.qpos[6] = 0;
    policy.defaultPose.forEach((value, index) => { data.qpos[jointAddresses[index].qpos] = value; });
    data.qvel.fill(0);
    data.ctrl.fill(0);
    simulation.command = [...scenario.command];
    simulation.action.fill(0);
    simulation.actionPrevious.fill(0);
    simulation.actionHistory = [];
    simulation.origoHistory = [];
    simulation.imuQueue = [];
    runtime.reset();
    settleSpawnHeight(mujoco, model, data);

    const ticks = Math.round(scenario.seconds / POLICY_DT);
    const warmupTick = Math.round(WARMUP_SECONDS / POLICY_DT);
    const samples = [];
    let previousDq = jointAddresses.map((address) => data.qvel[address.dof]);
    let fell = false;
    let elapsed = 0;
    for (let tick = 0; tick < ticks; tick += 1) {
      await runtime.step(() => true);
      for (let step = 0; step < PHYSICS_STEPS; step += 1) {
        runtime.applyControl(step);
        mujoco.mj_step(model, data);
      }
      elapsed = (tick + 1) * POLICY_DT;
      const qpos = Array.from(data.qpos.slice(0, 7));
      const qvel = Array.from(data.qvel.slice(0, 6));
      const [vx, vy] = bodyLinearVelocity(qpos, qvel);
      const wz = data.qvel[5];
      const tilt = tiltRadians(qpos);
      const height = data.qpos[2];
      const dq = jointAddresses.map((address) => data.qvel[address.dof]);
      const ddq = dq.map((value, index) => (value - previousDq[index]) / POLICY_DT);
      previousDq = dq;
      const torque = data.actuator_force
        ? Array.from(data.actuator_force)
        : jointAddresses.map((address) => data.qfrc_actuator[address.dof]);
      const power = torque.reduce((sum, value, index) => sum + Math.abs(value * dq[index]), 0);
      if (![vx, vy, wz, tilt, height, ...dq, ...torque].every(Number.isFinite)) {
        fell = true;
        break;
      }
      if (tick >= warmupTick) samples.push({ vx, vy, wz, tilt, height, dq, ddq, torque, power });
      if (tilt > FALL_TILT || height < FALL_HEIGHT) {
        fell = true;
        break;
      }
    }
    const finalQpos = Array.from(data.qpos.slice(0, 7));
    const finalState = {
      x: round(data.qpos[0]), y: round(data.qpos[1]), height: round(data.qpos[2]),
      tilt: tiltRadians(finalQpos),
      quat: Array.from(data.qpos.slice(3, 7)).map(round),
    };
    const result = summarize(scenario, samples, elapsed, fell, finalState);
    results.push(result);
    console.log([
      scenario.name.padEnd(20),
      result.completed ? "OK  " : "FALL",
      `t=${result.survival_seconds.toFixed(2)}s`,
      `xy=${result.mean_xy_error_m_s ?? "n/a"}`,
      `yaw=${result.mean_yaw_abs_error_rad_s ?? "n/a"}`,
      `tilt=${result.mean_tilt_deg ?? "n/a"}deg`,
      `torque=${result.torque_rms_nm ?? "n/a"}Nm`,
    ].join("  "));
  }

  const aggregate = (scope) => {
    const selected = results.filter((result) => result.scope === scope);
    const completed = selected.filter((result) => result.completed);
    const metric = (key) => round(mean(completed.map((result) => result[key]).filter(Number.isFinite)));
    return {
      scenarios: selected.length,
      completed: completed.length,
      survival_rate: round(completed.length / selected.length),
      mean_xy_error_m_s: metric("mean_xy_error_m_s"),
      mean_yaw_abs_error_rad_s: metric("mean_yaw_abs_error_rad_s"),
      mean_tilt_deg: metric("mean_tilt_deg"),
      torque_rms_nm: metric("torque_rms_nm"),
      joint_speed_rms_rad_s: metric("joint_speed_rms_rad_s"),
      joint_accel_rms_rad_s2: metric("joint_accel_rms_rad_s2"),
      mean_abs_mechanical_power_w: metric("mean_abs_mechanical_power_w"),
    };
  };
  const report = {
    schema_version: 1,
    model: {
      name: policy.name,
      file: policy.file,
      sha256: createHash("sha256").update(policyBytes).digest("hex"),
      input_dimensions: inputDims,
      output_dimensions: outputDims,
      observation_layout: "5 frames × 72; term-major [ang, gravity, command, q, dq, previous_action]",
      action_semantics: "direct absolute joint targets; defaultPose + raw_action × actionScale",
      command_ranges: policy.commandRanges,
    },
    protocol: {
      engine: "@mujoco/mujoco 3.16 WASM + onnxruntime-web WASM",
      policy_dt_seconds: POLICY_DT,
      physics_steps_per_policy: PHYSICS_STEPS,
      physics_timestep_seconds: model.opt.timestep,
      warmup_seconds: WARMUP_SECONDS,
      fall_tilt_deg: 60,
      fall_height_m: FALL_HEIGHT,
      ground_friction: 0.9,
      delays: { imu_ticks: policy.imuDelayTicks ?? 0, motor_steps: policy.motorDelaySteps ?? 0 },
      reset: "defaultPose, zero velocity, settleSpawnHeight; no random perturbation",
      aggregation: "completed scenarios only for tracking/stability/torque means; survival includes all scenarios",
    },
    actuator: {
      configured_effort: policy.effort,
      model_ctrl_range: Array.from({ length: model.nu }, (_, index) => Array.from(model.actuator_ctrlrange.slice(index * 2, index * 2 + 2))),
      model_force_range: Array.from({ length: model.nu }, (_, index) => Array.from(model.actuator_forcerange.slice(index * 2, index * 2 + 2))),
      ankle_torque_limit_override: policy.ankleTorqueLimit ?? 0,
    },
    aggregate: { common: aggregate("common"), extended: aggregate("extended") },
    scenarios: results,
  };
  const outputDirectory = path.join(ROOT, "reports");
  await mkdir(outputDirectory, { recursive: true });
  const outputPath = path.join(outputDirectory, smoke ? "origo-amp-evaluation-smoke.json" : "origo-amp-evaluation.json");
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ output: outputPath, aggregate: report.aggregate }, null, 2));
  data.delete();
  model.delete();
  vfs.delete?.();
  await session.release();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
