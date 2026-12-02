// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    Mini3 四动作（Cuboi SuperMimic 29289）的参考动作资产与 v1.1 契约目标构造。
 *
 *    v1.1 契约把参考拆成 5 个输入张量，时间偏移与边界如下（全部 clamp 到末帧）：
 *      ref_joint_position      10 帧 × 21  偏移 +1..+10
 *      ref_joint_velocity      10 帧 × 21  偏移 +1..+10
 *      ref_root_position       10 帧 ×  3  偏移 +1..+10
 *      ref_root_orientation    12 帧 ×  4  偏移  0..+11（算参考角速度用，wxyz）
 *      ref_root_linear_velocity 10 帧 ×  3  偏移 +1..+10
 */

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
    throw new Error("Mini3 动作资产版本或机器人配置无效");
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
      throw new Error(`Mini3 动作资产 ${key} 长度不符：${data[key]?.length} / ${size}`);
    }
  }
  return {
    id: data.action,
    title: data.title || data.action,
    frames,
    fps: data.fps,
    jointPosition: Float32Array.from(data.jointPosition),
    jointVelocity: Float32Array.from(data.jointVelocity),
    rootPosition: Float32Array.from(data.rootPosition),
    rootOrientation: Float32Array.from(data.rootOrientation),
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
  const quaternion = motion.quaternionOrder === "wxyz"
    ? [motion.rootOrientation[offset], motion.rootOrientation[offset + 1], motion.rootOrientation[offset + 2], motion.rootOrientation[offset + 3]]
    : quaternionToWxyz(motion.rootOrientation, offset);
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
 * 四份动作资产的根姿态基准并不一致（按下面的分量顺序读，蒙古舞首帧是绕 z 轴 ~11°、
 * Breaking 是绕 z 轴 ~160°），而仿真器的初始根姿态是单位四元数。直接把原始值喂进去，
 * 策略会看到一个"已经转过角度"的参考，从而往地面里使劲——Breaking 就是这样摔的。
 * 归一化到首帧之后，参考与仿真器初始姿态一致。
 *
 * 分量顺序：资产里存的是 `[x, y, z, w]`（ROS 习惯），契约写的是 wxyz。
 * 判定依据：按 xyzw 读，四段动作的首帧机身都是正立的（上轴与世界 z 夹角 ≈0）；
 * 按 wxyz 读，Breaking 首帧会变成 180° 翻转（倒立），与"首帧关节 = 默认站立姿态"矛盾。
 */
function quaternionToWxyz(source, offset) {
  return [source[offset + 3], source[offset], source[offset + 1], source[offset + 2]];
}

export function normalizeMotionOrientation(motion) {
  const source = motion.rootOrientation;
  const [bw, bx, by, bz] = quaternionToWxyz(source, 0);
  const conj = [bw, -bx, -by, -bz];
  const out = new Float32Array(source.length);
  for (let frame = 0; frame < motion.frames; frame += 1) {
    const [w, x, y, z] = quaternionToWxyz(source, frame * 4);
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
