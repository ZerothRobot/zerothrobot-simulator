// Copyright (c) 2026-2027 zh
/**
 * 内容：构造 Bridge/Cuboi Mini3 策略的观测历史和静态参考目标。
 */

export const BRIDGE_OBSERVATION_SIZE = 69;
export const BRIDGE_HISTORY_LENGTH = 10;
export const BRIDGE_GOAL_SIZE = 520;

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
  for (let frame = 0; frame < 10; frame += 1) {
    const offset = frame * 52;
    goal.set([0, 0, -1], offset + 42);
    goal[offset + 51] = height;
  }
  return goal;
}

export function formatBridgeHistory(history) {
  const frames = [];
  for (let index = 0; index < BRIDGE_HISTORY_LENGTH; index += 1) frames.push(history.slice(index * BRIDGE_OBSERVATION_SIZE, (index + 1) * BRIDGE_OBSERVATION_SIZE));
  const result = new Float32Array(BRIDGE_HISTORY_LENGTH * BRIDGE_OBSERVATION_SIZE);
  let offset = 0;
  for (const [start, size] of [[0, 21], [21, 21], [42, 3], [45, 3], [48, 21]]) {
    for (const frame of frames) {
      result.set(frame.slice(start, start + size), offset);
      offset += size;
    }
  }
  return result;
}
