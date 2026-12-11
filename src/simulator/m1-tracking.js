// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    M1-EDU 动作跟踪策略（policy.onnx：obs_hist[1,600] + goal[1,460] → action[1,18]）的
 *    观测、参考窗口与关节顺序。
 *
 * 契约依据（全部来自权重与参考数据本身，不靠猜测）：
 *    - 权重图：goal → encoders.motion（460→…→32）→ 与 obs_hist（600）拼接 → decoder（632→18）；
 *      两个输入都先乘各自的归一化向量。decoder.scale 的分段常数（1.0 / 0.2 / 0.5 / 1.0 / 1.0）
 *      给出观测块宽 18 / 18 / 3 / 3 / 18，encoders.motion.scale 的逐列取值给出参考帧 46 列的语义。
 *    - 参考帧 reference_xiufu/*.npy（训练导出的 goal 帧）与 dance (copy)/*.npz 逐列比对确认：
 *      0..17 关节位置相对训练默认角、18..35 关节速度、36..38 重力投影（机体系）、
 *      39..41 机身角速度（机体系）、42..44 偏航系线速度、45 机身高度。
 *    - 教师强制回归（把机器人状态换成参考帧本身、上一拍动作用策略自己的输出）定出：
 *      历史按块优先、goal 窗口 +1..+10、动作缩放 0.5（四个片段最优 0.49~0.53，残差相关 0.97~0.99；
 *      缩放 0.25 / 1.0 的残差分别是 0.17~0.33 / 0.34~0.59）。
 *
 *    观测单帧 60 维：关节位置(18, 相对训练默认角) + 关节速度(18) + 机身角速度(3) + 重力投影(3)
 *                  + 上一拍原始动作(18)
 *    观测历史 10 帧，块优先（term-major）：块起点 0 / 180 / 360 / 390 / 420，块内时间升序（最旧在前）。
 *    参考 10 帧 × 46 维，帧优先（interleaved），取 tick+1 … tick+10，越界保持末帧。
 *    动作 18 维（策略序），目标 = 训练默认角 + 0.5 × action。
 */


import { tr } from "./i18n.js";

export const M1_TRACK_OBS_FRAME = 60;
export const M1_TRACK_GOAL_FRAME = 46;
export const M1_TRACK_HISTORY = 10;
export const M1_TRACK_FUTURE = 10;
export const M1_TRACK_OBSERVATION_SIZE = M1_TRACK_OBS_FRAME * M1_TRACK_HISTORY;
export const M1_TRACK_GOAL_SIZE = M1_TRACK_GOAL_FRAME * M1_TRACK_FUTURE;
export const M1_TRACK_ACTION_SCALE = 0.5;
export const M1_TRACK_FPS = 50;

/** 策略关节顺序（参考资产 jointNames：左臂 3 → 左腿 6 → 右臂 3 → 右腿 6）。 */
export const M1_TRACK_POLICY_JOINT_NAMES = [
  "left_arm_shoulder_pitch_joint", "left_arm_shoulder_roll_joint", "left_arm_elbow_roll_joint",
  "left_leg_hip_yaw_joint", "left_leg_hip_roll_joint", "left_leg_hip_pitch_joint",
  "left_leg_knee_pitch_joint", "left_leg_ankle_pitch_joint", "left_leg_ankle_roll_joint",
  "right_arm_shoulder_pitch_joint", "right_arm_shoulder_roll_joint", "right_arm_elbow_roll_joint",
  "right_leg_hip_yaw_joint", "right_leg_hip_roll_joint", "right_leg_hip_pitch_joint",
  "right_leg_knee_pitch_joint", "right_leg_ankle_pitch_joint", "right_leg_ankle_roll_joint",
];

/** 训练默认角（策略序）：由参考帧逐列反推，10 个干净片段完全一致。肩 roll ±0.1 与速度策略的默认角不同。 */
export const M1_TRACK_DEFAULT_POSE = [0, 0.1, 0, 0, 0, -0.261, 0.523, -0.261, 0, 0, -0.1, 0, 0, 0, -0.261, 0.523, -0.261, 0];

/** 策略关节顺序 → MJCF 顺序（config.js 里 m1EduJointNames 的下标）。 */
export const M1_TRACK_POLICY_INDICES = [12, 13, 14, 0, 1, 2, 3, 4, 5, 15, 16, 17, 6, 7, 8, 9, 10, 11];
const M1_TRACK_MJCF_INDICES = (() => {
  const inverse = new Array(M1_TRACK_POLICY_INDICES.length);
  M1_TRACK_POLICY_INDICES.forEach((mjcf, policy) => { inverse[mjcf] = policy; });
  return inverse;
})();
export { M1_TRACK_MJCF_INDICES };

/** 训练默认角（MJCF 顺序），config.js 的 defaultPose 直接用它。 */
export const M1_TRACK_DEFAULT_POSE_MJCF = (() => {
  const result = new Array(M1_TRACK_DEFAULT_POSE.length);
  M1_TRACK_POLICY_INDICES.forEach((mjcf, policy) => { result[mjcf] = M1_TRACK_DEFAULT_POSE[policy]; });
  return result;
})();

export function toM1TrackPolicyOrder(values) {
  return M1_TRACK_POLICY_INDICES.map((index) => values[index]);
}

export function fromM1TrackPolicyOrder(values) {
  const result = new Array(M1_TRACK_POLICY_INDICES.length);
  M1_TRACK_POLICY_INDICES.forEach((mjcf, policy) => { result[mjcf] = values[policy]; });
  return result;
}

/**
 * 解析参考动作资产（scripts/pack-m1-reference.mjs 生成）。
 * 资产直接存训练用的 46 列 goal 帧，运行时不再从根位姿二次推导，
 * 避免线速度坐标系（偏航系）这类推导细节在浏览器里走样。
 * @param {string | object} source json 文本或对象
 */
export function parseM1Motion(source) {
  const data = typeof source === "string" ? JSON.parse(source) : source;
  const frames = data?.frames;
  const ok = data?.version === 2
    && data.robot === "m1Edu"
    && data.fps === M1_TRACK_FPS
    && data.goalFrame === M1_TRACK_GOAL_FRAME
    && Number.isInteger(frames) && frames >= 2
    && Array.isArray(data.goal) && data.goal.length === frames * M1_TRACK_GOAL_FRAME
    && Array.isArray(data.jointNames) && data.jointNames.length === 18
    && data.jointNames.every((name, index) => name === M1_TRACK_POLICY_JOINT_NAMES[index]);
  if (!ok) throw new Error(tr("M1 动作资产格式无效"));
  const goal = Float32Array.from(data.goal);
  if (!goal.every(Number.isFinite)) throw new Error(tr("M1 动作资产包含非有限值"));
  return {
    version: 2,
    robot: "m1Edu",
    fps: data.fps,
    frames,
    title: data.title || tr("动作"),
    source: data.source || "",
    jointNames: data.jointNames,
    goal,
  };
}

export function clampM1Frame(motion, index) {
  return Math.max(0, Math.min(motion.frames - 1, index));
}

/** 单帧观测（60 维），关节量已在策略顺序。 */
export function buildM1TrackObservation({ jointPosition, jointVelocity, angularVelocity, projectedGravity, action, defaultPose }) {
  const frame = new Float32Array(M1_TRACK_OBS_FRAME);
  for (let i = 0; i < 18; i += 1) frame[i] = jointPosition[i] - defaultPose[i];
  frame.set(jointVelocity, 18);
  frame.set(angularVelocity, 36);
  frame.set(projectedGravity, 39);
  frame.set(action, 42);
  return frame;
}

// 观测按"块优先"排列（与权重里 decoder.scale 的分段一致）：
//   关节位置 10×18 | 关节速度 10×18 | 机身角速度 10×3 | 重力投影 10×3 | 上一拍动作 10×18
// start 是块在 600 维历史里的起点，frameStart 是同一块在 60 维单帧里的起点。
// 两者不能互相推导（块宽不同：18/18/3/3/18），必须各写各的。
export const M1_TRACK_OBS_BLOCKS = [
  { start: 0, size: 18, frameStart: 0 },
  { start: 180, size: 18, frameStart: 18 },
  { start: 360, size: 3, frameStart: 36 },
  { start: 390, size: 3, frameStart: 39 },
  { start: 420, size: 18, frameStart: 42 },
];

// 模块加载时校验块布局：历史（600）与单帧（60）都必须被恰好铺满一次。
// 之前这里把单帧起点写成 index * size（0/18/6/9/72），角速度与重力块被关节位置覆盖、动作块整块漏写，
// 观测静默走样而教师强制探针查不出来——所以把布局本身变成加载期断言。
(() => {
  const check = (length, ranges) => {
    const seen = new Uint8Array(length);
    for (const [from, size] of ranges) {
      for (let k = 0; k < size; k += 1) {
        if (from + k >= length) throw new Error(tr("M1 观测块布局越界"));
        if (seen[from + k]) throw new Error(tr("M1 观测块布局重叠"));
        seen[from + k] = 1;
      }
    }
    if (seen.some((value) => value !== 1)) throw new Error(tr("M1 观测块布局未铺满"));
  };
  const historyRanges = [];
  const frameRanges = [];
  M1_TRACK_OBS_BLOCKS.forEach((block) => {
    for (let step = 0; step < M1_TRACK_HISTORY; step += 1) historyRanges.push([block.start + step * block.size, block.size]);
    frameRanges.push([block.frameStart, block.size]);
  });
  check(M1_TRACK_OBSERVATION_SIZE, historyRanges);
  check(M1_TRACK_OBS_FRAME, frameRanges);
})();

/** 把单帧样本写进块布局的第 step 帧（0 = 最旧，9 = 最新）。 */
function writeM1TrackFrame(history, frame, step) {
  M1_TRACK_OBS_BLOCKS.forEach((block) => {
    history.set(frame.subarray(block.frameStart, block.frameStart + block.size), block.start + step * block.size);
  });
}

/** 10 帧滚动历史：每个块内部左移一帧，新样本落在各块末帧。 */
export function appendM1TrackHistory(history, frame) {
  M1_TRACK_OBS_BLOCKS.forEach((block) => {
    history.copyWithin(block.start, block.start + block.size, block.start + block.size * M1_TRACK_HISTORY);
  });
  writeM1TrackFrame(history, frame, M1_TRACK_HISTORY - 1);
  return history;
}

/** 用首帧填满历史，避免开场 10 拍是零。 */
export function seedM1TrackHistory(history, frame) {
  for (let step = 0; step < M1_TRACK_HISTORY; step += 1) writeM1TrackFrame(history, frame, step);
  return history;
}

/** 参考窗口（460 维）：从 tick+1 开始的 10 帧，帧优先，越界保持末帧。 */
export function m1TrackGoal(motion, tick) {
  const goal = new Float32Array(M1_TRACK_GOAL_SIZE);
  const frames = motion.goal;
  for (let step = 0; step < M1_TRACK_FUTURE; step += 1) {
    const frame = clampM1Frame(motion, tick + 1 + step) * M1_TRACK_GOAL_FRAME;
    goal.set(frames.subarray(frame, frame + M1_TRACK_GOAL_FRAME), step * M1_TRACK_GOAL_FRAME);
  }
  return goal;
}

/** 参考帧的关节绝对角（策略序），给参考虚影与诊断用。 */
export function m1TrackReferencePose(motion, tick) {
  const base = clampM1Frame(motion, tick) * M1_TRACK_GOAL_FRAME;
  return M1_TRACK_DEFAULT_POSE.map((value, index) => motion.goal[base + index] + value);
}

/**
 * 参考首帧的出生状态：关节绝对角（MJCF 顺序）、根高度、只含倾斜的根四元数。
 * 参考帧里没有偏航与水平位置，机器人从原点、朝向零起步；倾斜按首帧重力投影还原，
 * 这样第一拍策略看到的机体姿态与训练时一致。
 */
export function m1TrackSpawn(motion) {
  const gravity = [motion.goal[36], motion.goal[37], motion.goal[38]];
  const axisLength = Math.hypot(gravity[0], gravity[1]);
  const quaternion = [1, 0, 0, 0];
  if (axisLength > 1e-6) {
    // 把机体系里的重力方向旋到世界系 −z 的最小旋转：轴 = g × (0,0,−1)，角 = acos(−g_z)。
    const angle = Math.acos(Math.max(-1, Math.min(1, -gravity[2])));
    const half = angle / 2;
    quaternion[0] = Math.cos(half);
    quaternion[1] = (-gravity[1] / axisLength) * Math.sin(half);
    quaternion[2] = (gravity[0] / axisLength) * Math.sin(half);
  }
  return {
    jointPosition: fromM1TrackPolicyOrder(m1TrackReferencePose(motion, 0)),
    height: motion.goal[45],
    quaternion,
  };
}
