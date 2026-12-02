// Copyright (c) 2026-2027 zh
/**
 * 内容：构造 M1-EDU 18 自由度速度策略观测及五帧历史。
 */

export const M1_EDU_OBSERVATION_SIZE = 47;
export const M1_EDU_HISTORY_LENGTH = 5;
export const M1_EDU_COMMAND_SCALE = [4, 1, 1];
export const M1_EDU_ANGULAR_VELOCITY_SCALE = 1.5;
export const M1_EDU_PHASE_PERIOD = 1.2;
export const M1_EDU_POLICY_INDICES = [12, 13, 14, 0, 1, 2, 3, 4, 5, 15, 16, 17, 6, 7, 8, 9, 10, 11];

export function toM1EduPolicyOrder(values) {
  return M1_EDU_POLICY_INDICES.map((index) => values[index]);
}

export function fromM1EduPolicyOrder(values) {
  const result = new Array(M1_EDU_POLICY_INDICES.length);
  M1_EDU_POLICY_INDICES.forEach((index, policyIndex) => { result[index] = values[policyIndex]; });
  return result;
}

export function buildM1EduObservation({ command, angularVelocity, projectedGravity, jointPosition, defaultPose, action, phase, walking }) {
  const observation = new Float32Array(M1_EDU_OBSERVATION_SIZE);
  let offset = 0;
  observation.set(command.map((value, index) => value * M1_EDU_COMMAND_SCALE[index]), offset); offset += 3;
  observation.set(angularVelocity.map((value) => value * M1_EDU_ANGULAR_VELOCITY_SCALE), offset); offset += 3;
  observation.set(projectedGravity, offset); offset += 3;
  observation.set(jointPosition.map((value, index) => value - defaultPose[index]), offset); offset += 18;
  observation.set(action, offset); offset += 18;
  if (walking) {
    observation[offset] = Math.sin(phase * Math.PI * 2);
    observation[offset + 1] = Math.cos(phase * Math.PI * 2);
  }
  return observation;
}

export function appendM1EduHistory(history, observation) {
  history.copyWithin(0, observation.length);
  history.set(observation, history.length - observation.length);
  return history;
}
