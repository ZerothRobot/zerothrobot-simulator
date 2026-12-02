// Copyright (c) 2026-2027 zh
/**
 * 内容：构造 Mini3（Bridge）SuperMimic 策略的观测历史和静态参考目标。
 * 维度与偏移取自 robot-policy-onnx 契约包 supermimic-cuboi-mini3-seed0 的 onnx_contract.yaml：
 *   obs_hist [1,690]：5 个特征块 × 10 帧，块内时间偏移 -9..0（previous_action 为 -10..-1）；
 *   goal     [1,520]：10 帧 × 52，interleaved_blocks，时间偏移 +1..+10；
 *   输出     joint_position_target = default_position + 0.25 × raw_action。
 */

/** 单帧观测宽度：关节位置 21 + 关节速度 21 + 机身角速度 3 + 重力方向 3 + 上一步动作 21。 */
export const BRIDGE_OBSERVATION_SIZE = 69;
export const BRIDGE_HISTORY_LENGTH = 10;
/** 单帧参考目标宽度：参考关节位置 21 + 参考关节速度 21 + 重力 3 + 角速度 3 + 线速度 3 + 高度 1。 */
export const BRIDGE_GOAL_FRAME_SIZE = 52;
export const BRIDGE_GOAL_SIZE = BRIDGE_GOAL_FRAME_SIZE * BRIDGE_HISTORY_LENGTH;
/** 参考重力在单帧目标内的偏移，契约声明为 world 向量 [0,0,-1] 经参考根部反向旋转。 */
export const BRIDGE_GOAL_GRAVITY_OFFSET = 42;
/** 根部高度在单帧目标内的偏移。 */
export const BRIDGE_GOAL_HEIGHT_OFFSET = 51;
/** 观测展平顺序：按契约 flatten_order C 把每个特征块的全部帧连排（block-major）。 */
export const BRIDGE_OBSERVATION_BLOCKS = [[0, 21], [21, 21], [42, 3], [45, 3], [48, 21]];

export function buildBridgeObservation({ jointPosition, jointVelocity, angularVelocity, projectedGravity, action, defaultPose }) {
  return Float32Array.from([
    ...jointPosition.map((value, index) => value - defaultPose[index]),
    ...jointVelocity,
    ...angularVelocity,
    ...projectedGravity,
    ...action,
  ]);
}

export function initializeBridgeHistory(history, observation) {
  for (let offset = 0; offset < history.length; offset += observation.length) history.set(observation, offset);
  return history;
}

export function appendBridgeHistory(history, observation) {
  history.copyWithin(0, observation.length);
  history.set(observation, history.length - observation.length);
  return history;
}

export function buildBridgeGoal(height) {
  const goal = new Float32Array(BRIDGE_GOAL_SIZE);
  for (let frame = 0; frame < BRIDGE_HISTORY_LENGTH; frame += 1) {
    const offset = frame * BRIDGE_GOAL_FRAME_SIZE;
    goal.set([0, 0, -1], offset + BRIDGE_GOAL_GRAVITY_OFFSET);
    goal[offset + BRIDGE_GOAL_HEIGHT_OFFSET] = height;
  }
  return goal;
}

export function formatBridgeHistory(history) {
  const frames = [];
  for (let index = 0; index < BRIDGE_HISTORY_LENGTH; index += 1) frames.push(history.slice(index * BRIDGE_OBSERVATION_SIZE, (index + 1) * BRIDGE_OBSERVATION_SIZE));
  const result = new Float32Array(BRIDGE_HISTORY_LENGTH * BRIDGE_OBSERVATION_SIZE);
  let offset = 0;
  for (const [start, size] of BRIDGE_OBSERVATION_BLOCKS) {
    for (const frame of frames) {
      result.set(frame.slice(start, start + size), offset);
      offset += size;
    }
  }
  return result;
}
