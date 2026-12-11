// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    Mini3 四动作（Cuboi SuperMimic 29642（小地形微调））的参考动作资产与 v1.1 契约目标构造。
 *
 *    v1.1 契约把参考拆成 5 个输入张量，时间偏移与边界如下（全部 clamp 到末帧）：
 *      ref_joint_position      10 帧 × 21  偏移 +1..+10
 *      ref_joint_velocity      10 帧 × 21  偏移 +1..+10
 *      ref_root_position       10 帧 ×  3  偏移 +1..+10
 *      ref_root_orientation    12 帧 ×  4  偏移  0..+11（算参考角速度用，wxyz）
 *      ref_root_linear_velocity 10 帧 ×  3  偏移 +1..+10
 */


import { tr } from "./i18n.js";

export const BRIDGE_MOTION_JOINT_COUNT = 21;
export const BRIDGE_MOTION_FPS = 50;
export const BRIDGE_MOTION_FUTURE = 10;
export const BRIDGE_MOTION_ORIENTATION_FRAMES = 12;

export const BRIDGE_MOTION_GOAL_INPUTS = [
  { name: "ref_joint_position", key: "jointPosition", width: BRIDGE_MOTION_JOINT_COUNT * BRIDGE_MOTION_FUTURE },
  { name: "ref_joint_velocity", key: "jointVelocity", width: BRIDGE_MOTION_JOINT_COUNT * BRIDGE_MOTION_FUTURE },
  { name: "ref_root_position", key: "rootPosition", width: 3 * BRIDGE_MOTION_FUTURE },
  { name: "ref_root_orientation", key: "rootOrientation", width: 4 * BRIDGE_MOTION_ORIENTATION_FRAMES },
  { name: "ref_root_linear_velocity", key: "rootLinearVelocity", width: 3 * BRIDGE_MOTION_FUTURE },
];

/** 解析 pack-bridge-motion.py 产出的动作资产。 */
export function parseBridgeMotion(source) {
  const data = typeof source === "string" ? JSON.parse(source) : source;
  if (data?.version !== 1 || data.robot !== "bridge" || data.fps !== BRIDGE_MOTION_FPS) {
    throw new Error(tr("Mini3 动作资产版本或机器人配置无效"));
  }
  const frames = data.frames;
  const need = {
    jointPosition: frames * BRIDGE_MOTION_JOINT_COUNT,
    jointVelocity: frames * BRIDGE_MOTION_JOINT_COUNT,
    rootPosition: frames * 3,
    rootOrientation: frames * 4,
    rootLinearVelocity: frames * 3,
  };
  for (const [key, size] of Object.entries(need)) {
    if (!Array.isArray(data[key]) || data[key].length !== size) {
      throw new Error(tr("Mini3 动作资产 {0} 长度不符：{1} / {2}", key, data[key]?.length, size));
    }
  }
  // 文件里存的是 [x, y, z, w]（ROS 习惯），契约的 ref_root_orientation 要 wxyz。
  // 这里一次性换成 wxyz，下游（策略输入、虚影）统一按 wxyz 解读，不再各处换算。
  const rawOrientation = data.rootOrientation;
  const orientation = new Float32Array(rawOrientation.length);
  for (let frame = 0; frame < frames; frame += 1) {
    const offset = frame * 4;
    orientation[offset] = rawOrientation[offset + 3];
    orientation[offset + 1] = rawOrientation[offset];
    orientation[offset + 2] = rawOrientation[offset + 1];
    orientation[offset + 3] = rawOrientation[offset + 2];
  }
  return {
    id: data.action,
    title: data.title || data.action,
    frames,
    fps: data.fps,
    jointPosition: Float32Array.from(data.jointPosition),
    jointVelocity: Float32Array.from(data.jointVelocity),
    rootPosition: Float32Array.from(data.rootPosition),
    rootOrientation: orientation,
    quaternionOrder: "wxyz",
    rootLinearVelocity: Float32Array.from(data.rootLinearVelocity),
  };
}

/** 契约的 boundary: clamp —— 越过末帧就保持最后一帧。 */
export function clampMotionFrame(motion, index) {
  return Math.max(0, Math.min(motion.frames - 1, index | 0));
}

function copyWindow(target, offset, source, frameIndex, width) {
  target.set(source.subarray(frameIndex * width, frameIndex * width + width), offset);
}

/**
 * 构造某一拍要喂给策略的 5 个参考张量。
 * @param {ReturnType<typeof parseBridgeMotion>} motion
 * @param {number} tick 当前参考拍（0 起）
 */
export function bridgeMotionGoals(motion, tick) {
  const goal = {
    ref_joint_position: new Float32Array(21 * BRIDGE_MOTION_FUTURE),
    ref_joint_velocity: new Float32Array(21 * BRIDGE_MOTION_FUTURE),
    ref_root_position: new Float32Array(3 * BRIDGE_MOTION_FUTURE),
    ref_root_orientation: new Float32Array(4 * BRIDGE_MOTION_ORIENTATION_FRAMES),
    ref_root_linear_velocity: new Float32Array(3 * BRIDGE_MOTION_FUTURE),
  };
  for (let step = 0; step < BRIDGE_MOTION_FUTURE; step += 1) {
    const frame = clampMotionFrame(motion, tick + 1 + step);
    copyWindow(goal.ref_joint_position, step * 21, motion.jointPosition, frame, 21);
    copyWindow(goal.ref_joint_velocity, step * 21, motion.jointVelocity, frame, 21);
    copyWindow(goal.ref_root_position, step * 3, motion.rootPosition, frame, 3);
    copyWindow(goal.ref_root_linear_velocity, step * 3, motion.rootLinearVelocity, frame, 3);
  }
  for (let step = 0; step < BRIDGE_MOTION_ORIENTATION_FRAMES; step += 1) {
    const frame = clampMotionFrame(motion, tick + step);
    copyWindow(goal.ref_root_orientation, step * 4, motion.rootOrientation, frame, 4);
  }
  return goal;
}

/**
 * 参考姿态（当前拍），给参考虚影用。
 *
 * 注意：资产里的 rootOrientation 是 xyzw（ROS 顺序，契约写的是 wxyz，实测以 xyzw 读才自洽），
 * 而 MuJoCo 的 qpos 要 wxyz，所以这里额外给出 quaternion。
 */
export function bridgeMotionFrame(motion, tick) {
  const frame = clampMotionFrame(motion, tick);
  const offset = frame * 4;
  const quaternion = [motion.rootOrientation[offset], motion.rootOrientation[offset + 1], motion.rootOrientation[offset + 2], motion.rootOrientation[offset + 3]];
  const [w, x, y, z] = quaternion;
  return {
    jointPosition: motion.jointPosition.subarray(frame * 21, frame * 21 + 21),
    rootPosition: motion.rootPosition.subarray(frame * 3, frame * 3 + 3),
    rootOrientation: motion.rootOrientation.subarray(offset, offset + 4),
    quaternion,
    seconds: frame / motion.fps,
  };
}

/**
 * 把参考姿态重新基准化：q_norm = q0^-1 · q，使第 0 帧为单位四元数。
 *
 * 注意：**正式喂给策略的是原始朝向**（契约 extensions.com.supermimic.mini3.motion
 * .quaternion_normalization = false，参考按交付包 golden 就是未归一化的值）。
 * 这个函数只保留给诊断开关（__simulatorDebug.setOrientationNormalize）与回归测试用，
 * 用来对比"首帧归一化"对闭环的影响：各段动作首帧偏航并不一样
 * （蒙古舞 10.8°、后空翻 8.4°、团身后空翻 −113°、霹雳舞 160°），归一化相当于整体
 * 旋转参考，偏差越大越容易被看出来。
 *
 * 输入已是 wxyz 顺序（parseBridgeMotion 统一转过）。
 */
export function normalizeMotionOrientation(motion) {
  const source = motion.rootOrientation;
  const [bw, bx, by, bz] = [source[0], source[1], source[2], source[3]];
  const conj = [bw, -bx, -by, -bz];
  const out = new Float32Array(source.length);
  for (let frame = 0; frame < motion.frames; frame += 1) {
    const offset = frame * 4;
    const w = source[offset], x = source[offset + 1], y = source[offset + 2], z = source[offset + 3];
    const rw = conj[0] * w - conj[1] * x - conj[2] * y - conj[3] * z;
    const rx = conj[0] * x + conj[1] * w + conj[2] * z - conj[3] * y;
    const ry = conj[0] * y - conj[1] * z + conj[2] * w + conj[3] * x;
    const rz = conj[0] * z + conj[1] * y - conj[2] * x + conj[3] * w;
    // 结果按 [w, x, y, z] 写回，并用 quaternionOrder 标记，下游（策略输入、虚影）按同一约定解读。
    // 这一版是实测能跑出翻转的（后空翻 177°、团身后空翻 169°）；改成 xyzw 写回后掉到 96°/106°。
    out[frame * 4] = rw;
    out[frame * 4 + 1] = rx;
    out[frame * 4 + 2] = ry;
    out[frame * 4 + 3] = rz;
  }
  return { ...motion, rootOrientation: out, quaternionOrder: "wxyz" };
}

/**
 * 把整段参考绕世界 z 轴刚性旋转 −yaw0，使首帧偏航归零。
 *
 * 用途：让机器人保持"单位初始姿态"（不动自身相位），改由参考来对齐。
 * 必须是刚性旋转——根位置、根线速度、根朝向同时转；只转朝向会让参考自身不自洽
 * （位置按原方向前进、朝向却已归零），实测根位置跟随误差反而变大（0.362 → 0.518 m）。
 *
 * @param {ReturnType<typeof parseBridgeMotion>} motion 朝向已按 wxyz 存放的动作资产
 */
export function rotateMotionToZeroYaw(motion) {
  const [w0, x0, y0, z0] = [motion.rootOrientation[0], motion.rootOrientation[1], motion.rootOrientation[2], motion.rootOrientation[3]];
  const yaw = Math.atan2(2 * (w0 * z0 + x0 * y0), 1 - 2 * (y0 * y0 + z0 * z0));
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  // 绕 z 轴转 −yaw 的四元数（wxyz）
  const rw = Math.cos(yaw / 2), rz = -Math.sin(yaw / 2);
  const position = new Float32Array(motion.rootPosition.length);
  const linear = new Float32Array(motion.rootLinearVelocity.length);
  const orientation = new Float32Array(motion.rootOrientation.length);
  for (let frame = 0; frame < motion.frames; frame += 1) {
    const p = frame * 3;
    const x = motion.rootPosition[p], y = motion.rootPosition[p + 1], z = motion.rootPosition[p + 2];
    position[p] = x * cos + y * sin;
    position[p + 1] = -x * sin + y * cos;
    position[p + 2] = z;
    const vx = motion.rootLinearVelocity[p], vy = motion.rootLinearVelocity[p + 1], vz = motion.rootLinearVelocity[p + 2];
    linear[p] = vx * cos + vy * sin;
    linear[p + 1] = -vx * sin + vy * cos;
    linear[p + 2] = vz;
    // q' = R(−yaw) ⊗ q
    const o = frame * 4;
    const w = motion.rootOrientation[o], qx = motion.rootOrientation[o + 1];
    const qy = motion.rootOrientation[o + 2], qz = motion.rootOrientation[o + 3];
    orientation[o] = rw * w - rz * qz;
    orientation[o + 1] = rw * qx - rz * qy;
    orientation[o + 2] = rw * qy + rz * qx;
    orientation[o + 3] = rw * qz + rz * w;
  }
  return { ...motion, rootPosition: position, rootLinearVelocity: linear, rootOrientation: orientation, rotatedToZeroYaw: yaw };
}
