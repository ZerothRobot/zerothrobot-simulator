// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    构造各机器人策略输入，执行 ONNX 推理并将动作转换为关节控制量。
 *    通过运行状态读取器访问当前模型，避免与页面生命周期耦合。
 */

import {
  appendBridgeHistory,
  buildBridgeGoal,
  buildBridgeObservation,
  formatBridgeHistory,
  initializeBridgeHistory,
} from "./bridge.js";
import {
  appendM1EduHistory,
  buildM1EduObservation,
  fromM1EduPolicyOrder,
  M1_EDU_PHASE_PERIOD,
  toM1EduPolicyOrder,
} from "./m1-edu.js";
import {
  buildSuperMimicGoal,
  buildSuperMimicObservation,
  motionFrame,
} from "./supermimic.js";
import { robots } from "./config.js";

export function createPolicyRuntime({ ort, THREE, getContext }) {
  let lastPolicyObservation = new Float32Array();
  let lastMotionGoal = new Float32Array();

  function bodyQuaternion(data) {
    return new THREE.Quaternion(data.qpos[4], data.qpos[5], data.qpos[6], data.qpos[3]);
  }

  function observation() {
    const { model, data, activePolicy, jointAddresses, simulation } = getContext();
    const torsoId = model.body("torso_link").id;
    const torsoQuat = data.xquat.slice(torsoId * 4, torsoId * 4 + 4);
    const torsoQuaternion = new THREE.Quaternion(torsoQuat[1], torsoQuat[2], torsoQuat[3], torsoQuat[0]);
    // MJLab 的 body_link_ang_vel_w 直接对应 MuJoCo data.cvel 的前三项；
    // cvel 按 body、每项 6 个数存储，前三项是世界坐标系角速度。
    const cvelOffset = torsoId * 6;
    const angularVelocity = new THREE.Vector3(data.cvel[cvelOffset], data.cvel[cvelOffset + 1], data.cvel[cvelOffset + 2]);
    angularVelocity.applyQuaternion(torsoQuaternion.clone().invert()).multiplyScalar(.2);
    const rootQuaternion = bodyQuaternion(data);
    const gravity = new THREE.Vector3(0, 0, -1).applyQuaternion(rootQuaternion.invert());
    const frame = {
      // 与 amp_env_cfg.py 的 actor_terms 对齐：角速度缩放为 0.2，速度指令保持
      // m/s 和 rad/s 原值，关节速度缩放为 0.05。
      ang: angularVelocity.toArray(),
      gravity: gravity.toArray(),
      command: [...simulation.command],
      q: jointAddresses.map((address, index) => data.qpos[address.qpos] - activePolicy.defaultPose[index]),
      dq: jointAddresses.map((address) => data.qvel[address.dof] * .05),
      action: Array.from(simulation.action),
    };
    simulation.origoHistory.push(frame);
    if (simulation.origoHistory.length > 5) simulation.origoHistory.shift();
    while (simulation.origoHistory.length < 5) simulation.origoHistory.unshift(frame);
    // mjlab 的 ObservationManager 按观测项分别保存历史，再按观测项拼接。
    const values = [];
    for (const term of ["ang", "gravity", "command", "q", "dq", "action"]) {
      for (const historyFrame of simulation.origoHistory) values.push(...historyFrame[term]);
    }
    lastPolicyObservation = new Float32Array(values);
    lastMotionGoal = new Float32Array();
    return lastPolicyObservation;
  }

  function m1EduObservation() {
    const { model, data, activePolicy, jointAddresses, simulation } = getContext();
    const baseId = model.body("base_link").id;
    const quaternion = bodyQuaternion(data);
    const cvelOffset = baseId * 6;
    const angularVelocity = new THREE.Vector3(data.cvel[cvelOffset], data.cvel[cvelOffset + 1], data.cvel[cvelOffset + 2])
      .applyQuaternion(quaternion.clone().invert()).toArray();
    const projectedGravity = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion.clone().invert()).toArray();
    const walking = Math.hypot(simulation.command[0], simulation.command[1]) > .01 || Math.abs(simulation.command[2]) > .05;
    const frame = buildM1EduObservation({
      command: simulation.command,
      angularVelocity,
      projectedGravity,
      jointPosition: toM1EduPolicyOrder(jointAddresses.map((address) => data.qpos[address.qpos])),
      defaultPose: toM1EduPolicyOrder(activePolicy.defaultPose),
      action: toM1EduPolicyOrder(simulation.action),
      phase: (data.time % M1_EDU_PHASE_PERIOD) / M1_EDU_PHASE_PERIOD,
      walking,
    });
    appendM1EduHistory(simulation.m1EduHistory, frame);
    lastPolicyObservation = simulation.m1EduHistory.slice();
    lastMotionGoal = new Float32Array();
    return lastPolicyObservation;
  }

  function bridgeInput() {
    const { model, data, activePolicy, jointAddresses, simulation } = getContext();
    const baseId = model.body("base_link").id;
    const quaternion = bodyQuaternion(data);
    const offset = baseId * 6;
    const angularVelocity = new THREE.Vector3(data.cvel[offset], data.cvel[offset + 1], data.cvel[offset + 2])
      .applyQuaternion(quaternion.clone().invert()).toArray();
    const gravity = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion.clone().invert()).toArray();
    const frame = buildBridgeObservation({
      jointPosition: jointAddresses.map((address) => data.qpos[address.qpos]),
      jointVelocity: jointAddresses.map((address) => data.qvel[address.dof]),
      angularVelocity,
      projectedGravity: gravity,
      action: simulation.action,
      defaultPose: activePolicy.defaultPose,
    });
    if (!simulation.bridgeHistory.some((value) => value !== 0)) initializeBridgeHistory(simulation.bridgeHistory, frame);
    appendBridgeHistory(simulation.bridgeHistory, frame);
    lastPolicyObservation = formatBridgeHistory(simulation.bridgeHistory);
    lastMotionGoal = buildBridgeGoal(robots.bridge.height);
    return { history: lastPolicyObservation, goal: lastMotionGoal };
  }

  function superMimicInput() {
    const { model, data, activePolicy, jointAddresses, simulation, referenceClip } = getContext();
    const reference = motionFrame(referenceClip, simulation.referenceFrame);
    const rootQuaternion = bodyQuaternion(data);
    const rootId = model.body("base_link").id;
    const offset = rootId * 6;
    const frame = buildSuperMimicObservation({
      jointPosition: jointAddresses.map((address) => data.qpos[address.qpos]),
      jointVelocity: jointAddresses.map((address) => data.qvel[address.dof]),
      defaultPose: activePolicy.defaultPose,
      rootQuaternion: [rootQuaternion.w, rootQuaternion.x, rootQuaternion.y, rootQuaternion.z],
      rootAngularVelocity: Array.from(data.cvel.slice(offset, offset + 3)),
      previousAction: Array.from(simulation.action),
      referenceQuaternion: reference.subarray(3, 7),
    });
    if (!simulation.supermimicHistory.length) {
      simulation.firstSuperMimicObservation = Array.from(frame);
      simulation.supermimicHistory = Array.from({ length: activePolicy.historyLength }, () => frame);
    } else {
      simulation.supermimicHistory.push(frame);
      if (simulation.supermimicHistory.length > activePolicy.historyLength) simulation.supermimicHistory.shift();
    }
    lastPolicyObservation = frame;
    lastMotionGoal = buildSuperMimicGoal(referenceClip, simulation.referenceFrame, activePolicy.goalFrames);
    if (!simulation.firstSuperMimicGoal.length) simulation.firstSuperMimicGoal = Array.from(lastMotionGoal);
    const history = new Float32Array(activePolicy.historyLength * activePolicy.inputSize);
    simulation.supermimicHistory.forEach((item, index) => history.set(item, index * activePolicy.inputSize));
    return { history, goal: lastMotionGoal };
  }

  async function step(isCurrent) {
    const { activePolicy, policySession, simulation } = getContext();
    const session = policySession;
    const targetAction = simulation.action;
    const previousHistory = {
      origoHistory: [...simulation.origoHistory],
      m1EduHistory: simulation.m1EduHistory.slice(),
      supermimicHistory: [...simulation.supermimicHistory],
      bridgeHistory: simulation.bridgeHistory.slice(),
      firstSuperMimicObservation: simulation.firstSuperMimicObservation,
      firstSuperMimicGoal: simulation.firstSuperMimicGoal,
    };
    const previousObservation = lastPolicyObservation, previousGoal = lastMotionGoal;
    let committed = false;
    const feeds = {};
    const outputName = session.outputNames[0];
    if (activePolicy.mode === "supermimic" || activePolicy.mode === "bridge") {
      const { history, goal } = activePolicy.mode === "bridge" ? bridgeInput() : superMimicInput();
      feeds[activePolicy.historyInputName] = new ort.Tensor("float32", history, activePolicy.mode === "bridge" ? [1, history.length] : [1, activePolicy.historyLength, activePolicy.inputSize]);
      if (!history.every(Number.isFinite) || !goal.every(Number.isFinite)) {
        const badHistory = history.findIndex((value) => !Number.isFinite(value));
        const badGoal = goal.findIndex((value) => !Number.isFinite(value));
        throw new Error(`策略输入包含非有限值: history[${badHistory}], goal[${badGoal}]`);
      }
      feeds[activePolicy.goalInputName] = new ort.Tensor("float32", goal, [1, activePolicy.goalSize]);
    } else {
      const obs = activePolicy.mode === "m1Edu" ? m1EduObservation() : observation();
      if (obs.length !== activePolicy.inputSize) throw new Error(`策略观测维度不匹配：${obs.length} / ${activePolicy.inputSize}`);
      feeds[session.inputNames[0]] = new ort.Tensor("float32", obs, [1, obs.length]);
    }
    let output;
    try {
      output = await session.run(feeds);
      if (!isCurrent()) return false;
      const actions = output[outputName].data;
      if (actions.length !== targetAction.length || !actions.every(Number.isFinite)) {
        throw new Error(`策略输出无效: ${actions.length}/${targetAction.length}, finite=${actions.every(Number.isFinite)}`);
      }
      if (activePolicy.mode === "m1Edu") simulation.action.set(fromM1EduPolicyOrder(actions));
      else targetAction.set(actions);
      committed = true;
    } finally {
      if (!committed) {
        Object.assign(simulation, previousHistory);
        lastPolicyObservation = previousObservation;
        lastMotionGoal = previousGoal;
      }
      Object.values(feeds).forEach((tensor) => tensor.dispose());
      Object.values(output || {}).forEach((tensor) => tensor.dispose());
    }
    simulation.actionHistory.push(Array.from(targetAction));
    if (simulation.actionHistory.length > 90) simulation.actionHistory.shift();
    return true;
  }

  function applyControl() {
    const { activePolicy, simulation, data, jointAddresses, actuatorAddresses } = getContext();
    jointAddresses.forEach((address, index) => {
      const target = activePolicy.defaultPose[index] + simulation.action[index] * activePolicy.actionScale[index];
      const torque = activePolicy.kp[index] * (target - data.qpos[address.qpos]) - activePolicy.kd[index] * data.qvel[address.dof];
      data.ctrl[actuatorAddresses[index]] = THREE.MathUtils.clamp(torque, -activePolicy.effort[index], activePolicy.effort[index]);
    });
  }

  function reset() {
    lastPolicyObservation = new Float32Array();
    lastMotionGoal = new Float32Array();
  }

  function diagnostics() {
    return { observation: lastPolicyObservation, goal: lastMotionGoal };
  }

  return { step, applyControl, reset, diagnostics };
}
