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
import { buildRlJaxFrame, integrateRlJaxAction, pushRlJaxHistory } from "./rl-jax.js";
import {
  addRlJaxMimicReferenceResidual,
  appendRlJaxMimicGoal,
  buildRlJaxMimicFrame,
  pushRlJaxMimicHistory,
} from "./rl-jax-mimic.js";

import { bridgeMotionGoals } from "./bridge-motion.js";
import {
  appendM1TrackHistory,
  buildM1TrackObservation,
  fromM1TrackPolicyOrder,
  m1TrackGoal,
  seedM1TrackHistory,
  toM1TrackPolicyOrder,
} from "./m1-tracking.js";
import {
  buildBridgeWalkFrame,
  flattenBridgeWalkHistory,
  fromBridgeWalkPolicyOrder,
  pushBridgeWalkFrame,
} from "./bridge-walk.js";
import { tr } from "./i18n.js";

export function createPolicyRuntime({ ort, THREE, getContext }) {
  let lastPolicyObservation = new Float32Array();
  let lastMotionGoal = new Float32Array();

  function bodyQuaternion(data) {
    return new THREE.Quaternion(data.qpos[4], data.qpos[5], data.qpos[6], data.qpos[3]);
  }

  // 部署说明：IMU 20 ms、电机 8 ms 的固定时延工况。IMU 20 ms 正好是一个控制拍
  // （20 ms），电机 8 ms 是 4 个物理子步（2 ms × 4）。观测用延迟后的 IMU 快照，
  // 控制的前 4 个子步下发上一拍的动作。
  function imuSample(model, data) {
    const baseId = model.body("base_link").id;
    const quaternion = bodyQuaternion(data);
    const inverse = quaternion.clone().invert();
    const offset = baseId * 6;
    return {
      angularVelocity: new THREE.Vector3(data.cvel[offset], data.cvel[offset + 1], data.cvel[offset + 2])
        .applyQuaternion(inverse).toArray(),
      projectedGravity: new THREE.Vector3(0, 0, -1).applyQuaternion(inverse).toArray(),
    };
  }

  function delayedImu(sample, ticks) {
    const { simulation } = getContext();
    if (!Array.isArray(simulation.imuQueue)) simulation.imuQueue = [];
    simulation.imuQueue.push(sample);
    while (simulation.imuQueue.length > ticks + 1) simulation.imuQueue.shift();
    return simulation.imuQueue[0];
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

  function rlJaxObservation() {
    const { data, activePolicy, jointAddresses, simulation } = getContext();
    const frame = buildRlJaxFrame({
      qpos: data.qpos,
      qvel: data.qvel,
      jointAddresses,
      defaultPose: activePolicy.defaultPose,
      command: simulation.command,
      action: simulation.action,
    });
    lastPolicyObservation = pushRlJaxHistory(simulation.origoHistory, frame);
    lastMotionGoal = new Float32Array();
    return lastPolicyObservation;
  }

  function rlJaxMimicObservation() {
    const { data, activePolicy, jointAddresses, simulation, referenceClip } = getContext();
    if (!referenceClip) throw new Error(tr("RoboRigo Mimic 动作参考未加载"));
    const frame = buildRlJaxMimicFrame({
      qpos: data.qpos,
      qvel: data.qvel,
      jointAddresses,
      defaultPose: activePolicy.defaultPose,
      action: simulation.action,
    });
    lastPolicyObservation = pushRlJaxMimicHistory(simulation.origoHistory, frame);
    // JAX Mimic clamps the future index to the final frame, including velocity channels.
    lastMotionGoal = buildSuperMimicGoal(referenceClip, simulation.referenceFrame, activePolicy.goalFrames, true);
    return appendRlJaxMimicGoal(lastPolicyObservation, lastMotionGoal);
  }

  // Mini3 Walk：机身系角速度 + 重力投影 + 指令 + (关节角−默认角) + 关节速度 + 上一拍动作，
  // 按 72 维单帧、10 帧历史拼接（walk_alignment.json 的 slices 定义）。
  // Mini3 四动作：观测历史与 bridge 完全一致，参考按契约拆成 5 个张量逐拍算。
  function bridgeMotionObservation() {
    const { model, data, activePolicy, jointAddresses, simulation, bridgeMotionClip } = getContext();
    if (!bridgeMotionClip) throw new Error(tr("Mini3 动作参考未加载"));
    const imu = delayedImu(imuSample(model, data), activePolicy.imuDelayTicks ?? 0);
    const frame = buildBridgeObservation({
      jointPosition: jointAddresses.map((address) => data.qpos[address.qpos]),
      jointVelocity: jointAddresses.map((address) => data.qvel[address.dof]),
      angularVelocity: imu.angularVelocity,
      projectedGravity: imu.projectedGravity,
      action: simulation.action,
      defaultPose: activePolicy.defaultPose,
    });
    if (!simulation.bridgeHistory.some((value) => value !== 0)) initializeBridgeHistory(simulation.bridgeHistory, frame);
    appendBridgeHistory(simulation.bridgeHistory, frame);
    lastPolicyObservation = formatBridgeHistory(simulation.bridgeHistory);
    const goal = bridgeMotionGoals(bridgeMotionClip, simulation.referenceFrame);
    // 诊断用：把参考关节窗口挂到 diagnostics。goal 上，便于比对喂进去的参考是否对得上动作资产。
    lastMotionGoal = goal.ref_joint_position;
    return { history: lastPolicyObservation, goal };
  }

  function bridgeWalkObservation() {
    const { model, data, activePolicy, jointAddresses, simulation } = getContext();
    const baseId = model.body("base_link").id;
    const quaternion = bodyQuaternion(data);
    const inverse = quaternion.clone().invert();
    const offset = baseId * 6;
    const angularVelocity = new THREE.Vector3(data.cvel[offset], data.cvel[offset + 1], data.cvel[offset + 2])
      .applyQuaternion(inverse).toArray();
    const projectedGravity = new THREE.Vector3(0, 0, -1).applyQuaternion(inverse).toArray();
    const frame = buildBridgeWalkFrame({
      angularVelocity,
      projectedGravity,
      command: [simulation.command[0], simulation.command[1], simulation.command[2]],
      jointPosition: jointAddresses.map((address) => data.qpos[address.qpos]),
      jointVelocity: jointAddresses.map((address) => data.qvel[address.dof]),
      previousAction: simulation.action,
    });
    if (!simulation.bridgeWalkFrames.length) {
      // 进入 Walk 时把上一拍动作清零，用实际首帧填满 10 帧。
      simulation.action.fill(0);
      const first = buildBridgeWalkFrame({
        angularVelocity,
        projectedGravity,
        command: [simulation.command[0], simulation.command[1], simulation.command[2]],
        jointPosition: jointAddresses.map((address) => data.qpos[address.qpos]),
        jointVelocity: jointAddresses.map((address) => data.qvel[address.dof]),
        previousAction: simulation.action,
      });
      pushBridgeWalkFrame(simulation.bridgeWalkFrames, first);
      lastPolicyObservation = first;
      lastMotionGoal = new Float32Array();
      return flattenBridgeWalkHistory(simulation.bridgeWalkFrames);
    }
    pushBridgeWalkFrame(simulation.bridgeWalkFrames, frame);
    lastPolicyObservation = frame;
    lastMotionGoal = new Float32Array();
    return flattenBridgeWalkHistory(simulation.bridgeWalkFrames);
  }

  // M1-EDU 动作跟踪：与 bridgeMotion 同构，但参考窗口是一条 460 维向量。
  function m1EduTrackingObservation() {
    const { model, data, activePolicy, jointAddresses, simulation, m1TrackClip } = getContext();
    if (!m1TrackClip) throw new Error(tr("M1 动作参考未加载"));
    const baseId = model.body("base_link").id;
    const quaternion = bodyQuaternion(data);
    const inverse = quaternion.clone().invert();
    const cvelOffset = baseId * 6;
    const angularVelocity = new THREE.Vector3(data.cvel[cvelOffset], data.cvel[cvelOffset + 1], data.cvel[cvelOffset + 2])
      .applyQuaternion(inverse).toArray();
    const projectedGravity = new THREE.Vector3(0, 0, -1).applyQuaternion(inverse).toArray();
    const frame = buildM1TrackObservation({
      jointPosition: toM1TrackPolicyOrder(jointAddresses.map((address) => data.qpos[address.qpos])),
      jointVelocity: toM1TrackPolicyOrder(jointAddresses.map((address) => data.qvel[address.dof])),
      angularVelocity,
      projectedGravity,
      action: toM1TrackPolicyOrder(simulation.action),
      defaultPose: toM1TrackPolicyOrder(activePolicy.defaultPose),
    });
    if (!simulation.m1TrackHistory.some((value) => value !== 0)) seedM1TrackHistory(simulation.m1TrackHistory, frame);
    appendM1TrackHistory(simulation.m1TrackHistory, frame);
    lastPolicyObservation = simulation.m1TrackHistory;
    // v2 资产直接存训练用的 46 列参考帧，窗口偏移与末帧保持都在 m1TrackGoal 里。
    lastMotionGoal = m1TrackGoal(m1TrackClip, simulation.referenceFrame);
    return { history: simulation.m1TrackHistory, goal: lastMotionGoal };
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
    const { activePolicy, policySession, rlJaxPolicy, simulation } = getContext();
    const session = policySession;
    const targetAction = simulation.action;
    // 电机时延：保留上一拍动作，子步循环的前几步下发它。
    if (simulation.actionPrevious?.length === targetAction.length) simulation.actionPrevious.set(targetAction);
    const previousHistory = {
      origoHistory: [...simulation.origoHistory],
      m1EduHistory: simulation.m1EduHistory.slice(),
      supermimicHistory: [...simulation.supermimicHistory],
      bridgeHistory: simulation.bridgeHistory.slice(),
      referenceFrame: simulation.referenceFrame,
      bridgeWalkFrames: [...simulation.bridgeWalkFrames],
      firstSuperMimicObservation: simulation.firstSuperMimicObservation,
      firstSuperMimicGoal: simulation.firstSuperMimicGoal,
    };
    const previousObservation = lastPolicyObservation, previousGoal = lastMotionGoal;
    let committed = false;
    const feeds = {};
    const outputName = session.outputNames[0];
    if (activePolicy.mode === "m1EduTracking") {
      const { history, goal } = m1EduTrackingObservation();
      feeds[activePolicy.historyInputName] = new ort.Tensor("float32", history, [1, history.length]);
      feeds[activePolicy.goalInputName] = new ort.Tensor("float32", goal, [1, goal.length]);
      if (!history.every(Number.isFinite)) throw new Error(tr("策略输入包含非有限值: obs_hist"));
      if (!goal.every(Number.isFinite)) throw new Error(tr("策略输入包含非有限值: goal"));
    } else if (activePolicy.mode === "bridgeMotion") {
      const { history, goal } = bridgeMotionObservation();
      feeds[activePolicy.historyInputName] = new ort.Tensor("float32", history, [1, history.length]);
      for (const input of activePolicy.goalInputs) {
        feeds[input.name] = new ort.Tensor("float32", goal[input.name], [1, input.width]);
      }
      if (!history.every(Number.isFinite)) throw new Error(tr("策略输入包含非有限值: history"));
      for (const input of activePolicy.goalInputs) {
        if (!goal[input.name].every(Number.isFinite)) throw new Error(tr("策略输入包含非有限值: {0}", input.name));
      }
    } else if (activePolicy.mode === "supermimic" || activePolicy.mode === "bridge") {
      const { history, goal } = activePolicy.mode === "bridge" ? bridgeInput() : superMimicInput();
      feeds[activePolicy.historyInputName] = new ort.Tensor("float32", history, activePolicy.mode === "bridge" ? [1, history.length] : [1, activePolicy.historyLength, activePolicy.inputSize]);
      if (!history.every(Number.isFinite) || !goal.every(Number.isFinite)) {
        const badHistory = history.findIndex((value) => !Number.isFinite(value));
        const badGoal = goal.findIndex((value) => !Number.isFinite(value));
        throw new Error(tr("策略输入包含非有限值: history[{0}], goal[{1}]", badHistory, badGoal));
      }
      feeds[activePolicy.goalInputName] = new ort.Tensor("float32", goal, [1, activePolicy.goalSize]);
    } else {
      const obs = activePolicy.mode === "bridgeWalk"
        ? bridgeWalkObservation()
        : activePolicy.mode === "m1Edu" ? m1EduObservation()
          : activePolicy.mode === "rlJaxMimic" ? rlJaxMimicObservation()
            : activePolicy.mode === "rlJax" ? rlJaxObservation() : observation();
      if (obs.length !== activePolicy.inputSize) throw new Error(tr("策略观测维度不匹配：{0} / {1}", obs.length, activePolicy.inputSize));
      // RL-JAX 与 Mimic 都走 JS 前向：这里只需要一个带 data 的容器，不必再拉 ORT 的 Tensor
      feeds[session.inputNames[0]] = ["rlJax", "rlJaxMimic"].includes(activePolicy.mode)
        ? { data: obs, dims: [1, obs.length] }
        : new ort.Tensor("float32", obs, [1, obs.length]);
    }
    let output;
    try {
      if (["rlJax", "rlJaxMimic"].includes(activePolicy.mode) && rlJaxPolicy) {
        // 保留训练时的 BF16 输入/权重舍入和 FP32 累加，不经过 ONNX。
        const data = rlJaxPolicy.forward(feeds[session.inputNames[0]].data);
        output = { [outputName]: { data, dispose() {} } };
      } else {
        output = await session.run(feeds);
      }
      if (!isCurrent()) return false;
      const actions = output[outputName].data;
      if (actions.length !== targetAction.length || !actions.every(Number.isFinite)) {
        throw new Error(tr("策略输出无效: {0}/{1}, finite={2}", actions.length, targetAction.length, actions.every(Number.isFinite)));
      }
      if (activePolicy.mode === "m1Edu") simulation.action.set(fromM1EduPolicyOrder(actions));
      else if (activePolicy.mode === "m1EduTracking") simulation.action.set(fromM1TrackPolicyOrder(actions));
      else if (activePolicy.mode === "bridgeWalk") simulation.action.set(fromBridgeWalkPolicyOrder(actions));
      else if (activePolicy.mode === "rlJaxMimic") {
        targetAction.set(addRlJaxMimicReferenceResidual(actions, lastMotionGoal, activePolicy.defaultPose, activePolicy.actionScale));
      } else if (activePolicy.mode === "rlJax") {
        const integrated = integrateRlJaxAction(actions, targetAction, activePolicy.ode.dmax, activePolicy.ode.amax);
        targetAction.set(integrated);
      } else targetAction.set(actions);
      committed = true;
    } finally {
      if (!committed) {
        Object.assign(simulation, previousHistory);
        lastPolicyObservation = previousObservation;
        lastMotionGoal = previousGoal;
      }
      Object.values(feeds).forEach((tensor) => tensor.dispose?.());
      Object.values(output || {}).forEach((tensor) => tensor.dispose());
    }
    simulation.actionHistory.push(Array.from(targetAction));
    if (simulation.actionHistory.length > 90) simulation.actionHistory.shift();
    return true;
  }

  function applyControl(substep = 0) {
    const { activePolicy, simulation, data, jointAddresses, actuatorAddresses } = getContext();
    // 电机 8 ms 时延 = 前 4 个物理子步仍执行上一拍动作
    const delaySteps = activePolicy.motorDelaySteps ?? 0;
    const source = substep < delaySteps && simulation.actionPrevious?.length === simulation.action.length
      ? simulation.actionPrevious
      : simulation.action;
    // 契约 ankle_motor_torque_limit: 25.0 —— 踝关节在通用 effort 之外还有单独的力矩上限
    const ankleLimit = activePolicy.ankleTorqueLimit ?? 0;
    jointAddresses.forEach((address, index) => {
      const q = data.qpos[address.qpos];
      const qd = data.qvel[address.dof];
      // absoluteAction：策略直接输出关节目标角（不叠加默认角）
      const offset = activePolicy.absoluteAction ? 0 : activePolicy.defaultPose[index];
      const target = activePolicy.positionActuator
        ? Math.fround(offset + source[index] * activePolicy.actionScale[index])
        : offset + source[index] * activePolicy.actionScale[index];
      const kp = activePolicy.kp[index], kd = activePolicy.kd[index];
      const demand = kp * (target - q) - kd * qd;
      if (activePolicy.positionActuator) {
        // bf01d39 / 91200 配套执行器：速度相关力矩上限、输出轴摩擦，再换算为位置执行器 ctrl。
        const speed = Math.abs(qd);
        const x1 = activePolicy.peakSpeed[index], x2 = activePolicy.noLoadSpeed[index];
        const effort = activePolicy.effort[index];
        const limit = speed < x1 ? effort : THREE.MathUtils.clamp(-effort / Math.max(x2 - x1, 1e-6) * (speed - x1) + effort, 0, effort);
        const torque = THREE.MathUtils.clamp(demand, -limit, limit)
          - activePolicy.frictionStatic[index] * Math.tanh(qd / activePolicy.frictionVelocity)
          - activePolicy.frictionDynamic[index] * qd;
        data.ctrl[actuatorAddresses[index]] = q + (torque + kd * qd) / kp;
        return;
      }
      const limit = ankleLimit > 0 && address.ankle ? Math.min(activePolicy.effort[index], ankleLimit) : activePolicy.effort[index];
      data.ctrl[actuatorAddresses[index]] = THREE.MathUtils.clamp(demand, -limit, limit);
    });
  }

  function reset() {
    const { simulation } = getContext();
    lastPolicyObservation = new Float32Array();
    lastMotionGoal = new Float32Array();
    // 时延缓冲必须清掉，否则换动作后会先用上一段动作的残留。
    simulation.imuQueue = [];
    simulation.actionPrevious?.fill(0);
  }

  function diagnostics() {
    return { observation: lastPolicyObservation, goal: lastMotionGoal };
  }

  return { step, applyControl, reset, diagnostics };
}
