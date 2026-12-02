// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    OpenBridge / Mini3 Walk（板卡权重 sdk_98_01.onnx）的观测与动作对齐。
 *
 *    观测是 72 维单帧、按时间从旧到新拼 10 帧（720 维）。单帧布局：
 *      0:3   机身角速度（机身系，rad/s）
 *      3:6   重力在机身系的投影（直立约 [0,0,-1]）
 *      6:9   速度指令 vx vy yaw_rate（m/s, m/s, rad/s）
 *      9:30  关节角减默认角（rad，模型序）
 *      30:51 关节速度（rad/s，模型序）
 *      51:72 上一拍模型输出（已裁剪 ±100，未乘 0.25，模型序）
 *
 *    动作是 21 维模型序：target = default + 0.25 * clip(action)。
 *    模型序与仿真器关节序不同（腰部位置不一样），换算见 BRIDGE_WALK_MODEL_TO_SIM。
 */

export const BRIDGE_WALK_FRAME_SIZE = 72;
export const BRIDGE_WALK_HISTORY = 10;
export const BRIDGE_WALK_INPUT_SIZE = BRIDGE_WALK_FRAME_SIZE * BRIDGE_WALK_HISTORY;
export const BRIDGE_WALK_ACTION_SCALE = 0.25;
export const BRIDGE_WALK_ACTION_CLIP = 100;

// 模型下标 i 对应仿真器 jointNames 的下标。
// 模型的物理序把 waist_yaw 放在第 16 位（手臂占 12..15），仿真器把腰部放在 12。
export const BRIDGE_WALK_MODEL_TO_SIM = [0, 6, 12, 1, 7, 13, 17, 2, 8, 14, 18, 3, 9, 15, 19, 4, 10, 16, 20, 5, 11];

// alignment.json 里的图纸物理序（SDK/URDF）下标 -> 仿真器关节下标。
// 两者只差腰部的落位：物理序把手臂排在 12..15、腰在第 16 位。
export const BRIDGE_WALK_PHYSICAL_TO_SIM = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 12, 17, 18, 19, 20];

// 默认角（仿真器关节序，rad）：与 98_01 的 default_pos 换算后一致。
export const BRIDGE_WALK_DEFAULT_POSE = [
  -0.4, 0, 0, 0.8, -0.4, 0,
  -0.4, 0, 0, 0.8, -0.4, 0,
  0, 0, 0.25, 0, 1, 0, -0.25, 0, 1,
];

const clampTo = (value, limit) => Math.min(limit, Math.max(-limit, value));

/** 把仿真器关节序的量搬到模型序。 */
export function toBridgeWalkModelOrder(simOrderValues) {
  const out = new Float64Array(BRIDGE_WALK_MODEL_TO_SIM.length);
  BRIDGE_WALK_MODEL_TO_SIM.forEach((simIndex, modelIndex) => { out[modelIndex] = simOrderValues[simIndex]; });
  return out;
}

/** 把模型输出的动作搬到仿真器关节序，并裁剪到 ±100（未缩放）。 */
export function fromBridgeWalkPolicyOrder(modelActions) {
  const out = new Float64Array(BRIDGE_WALK_MODEL_TO_SIM.length);
  BRIDGE_WALK_MODEL_TO_SIM.forEach((simIndex, modelIndex) => {
    out[simIndex] = clampTo(Number(modelActions[modelIndex]) || 0, BRIDGE_WALK_ACTION_CLIP);
  });
  return out;
}

/**
 * 组装一帧 72 维观测。
 * @param {object} input
 * @param {number[]} input.angularVelocity 机身角速度（机身系）
 * @param {number[]} input.projectedGravity 重力在机身系的投影
 * @param {number[]} input.command vx / vy / yaw_rate
 * @param {ArrayLike<number>} input.jointPosition 仿真器关节序
 * @param {ArrayLike<number>} input.jointVelocity 仿真器关节序
 * @param {ArrayLike<number>} input.previousAction 仿真器关节序（未缩放的模型输出）
 */
export function buildBridgeWalkFrame({ angularVelocity, projectedGravity, command, jointPosition, jointVelocity, previousAction }) {
  const frame = new Float32Array(BRIDGE_WALK_FRAME_SIZE);
  frame.set(angularVelocity, 0);
  frame.set(projectedGravity, 3);
  frame.set(command, 6);
  const q = toBridgeWalkModelOrder(jointPosition);
  const dq = toBridgeWalkModelOrder(jointVelocity);
  const last = toBridgeWalkModelOrder(previousAction);
  for (let index = 0; index < 21; index += 1) {
    frame[9 + index] = q[index] - BRIDGE_WALK_DEFAULT_POSE[BRIDGE_WALK_MODEL_TO_SIM[index]];
    frame[30 + index] = dq[index];
    frame[51 + index] = clampTo(last[index], BRIDGE_WALK_ACTION_CLIP);
  }
  for (let index = 0; index < frame.length; index += 1) {
    if (!Number.isFinite(frame[index])) frame[index] = 0;
    frame[index] = clampTo(frame[index], 100);
  }
  return frame;
}

/**
 * 维护 10 帧历史：首帧就填满 10 帧（等价于"重复首帧"），之后滚动。
 * @param {Float32Array[]} frames 历史缓冲（原地修改）
 * @param {Float32Array} frame 本拍帧
 */
export function pushBridgeWalkFrame(frames, frame) {
  while (frames.length < BRIDGE_WALK_HISTORY) frames.unshift(frame);
  frames.push(frame);
  if (frames.length > BRIDGE_WALK_HISTORY) frames.shift();
}

/** 把历史拼成 [1,720] 的输入（旧 → 新）。 */
export function flattenBridgeWalkHistory(frames) {
  const values = new Float32Array(BRIDGE_WALK_INPUT_SIZE);
  frames.forEach((frame, index) => values.set(frame, index * BRIDGE_WALK_FRAME_SIZE));
  return values;
}

/**
 * 离线对照样本（walk_alignment.json 的 offline_reference）：
 * 静止直立、默认关节角、零指令、零历史动作 → 72 维帧重复 10 次。
 */
export const BRIDGE_WALK_REFERENCE = {
  frame: [
    0, 0, 0, 0, 0, -1, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ],
  expectedActionsModelOrder: [
    0.07739738374948502, 0.07617274671792984, 0.00023213960230350494, 0.0518382266163826,
    -0.049639321863651276, 0.2112182080745697, 0.2085808366537094, 0.015131181105971336,
    -0.013250451534986496, 0.031031537801027298, -0.02827507257461548, -0.03321744129061699,
    -0.031162748113274574, -0.004622355103492737, 0.003998275846242905, 0.12013164162635803,
    0.1151408851146698, -0.013435373082756996, -0.011454446241259575, -0.010856873355805874,
    0.011588271707296371,
  ],
  // 期望的物理序关节目标（rad），用来自检 default + 0.25 * action 与换序
  expectedTargetPhysicalRad: [
    -0.38065065406262877, 0.01295955665409565, 0.003782795276492834, 0.7916956396773458,
    -0.3699670895934105, -0.0027142183389514685, -0.38095681332051756, -0.012409830465912819,
    -0.003312612883746624, 0.7922093129716814, -0.3712147787213326, 0.002897067926824093,
    0.052804552018642426, 0.2577578844502568, -0.0011555887758731842, 0.9966411567293108,
    5.8034900575876236e-05, 0.05214520916342735, -0.25706876814365387, 0.0009995689615607262,
    0.9971363884396851,
  ],
  tolerance: 1e-5,
};

/** 参考输入：单帧重复 10 次。 */
export function bridgeWalkReferenceInput() {
  const values = new Float32Array(BRIDGE_WALK_INPUT_SIZE);
  for (let frame = 0; frame < BRIDGE_WALK_HISTORY; frame += 1) {
    values.set(BRIDGE_WALK_REFERENCE.frame, frame * BRIDGE_WALK_FRAME_SIZE);
  }
  return values;
}
