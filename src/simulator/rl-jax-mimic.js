// RoboRigo JAX Mimic v3: 4 × 69 proprioception + 10 × 57 future reference.
export const RL_JAX_MIMIC_FRAME_DIM = 69;
export const RL_JAX_MIMIC_HISTORY = 4;
export const RL_JAX_MIMIC_PROPRIO_SIZE = RL_JAX_MIMIC_FRAME_DIM * RL_JAX_MIMIC_HISTORY;
export const RL_JAX_MIMIC_GOAL_SIZE = 570;
export const RL_JAX_MIMIC_INPUT_SIZE = RL_JAX_MIMIC_PROPRIO_SIZE + RL_JAX_MIMIC_GOAL_SIZE;
export const RL_JAX_MIMIC_REFERENCE_Q_OFFSET = 15;

export function buildRlJaxMimicFrame({ qpos, qvel, jointAddresses, defaultPose, action }) {
  const frame = new Float32Array(RL_JAX_MIMIC_FRAME_DIM);
  frame.set(qvel.slice(3, 6), 0);
  const w = qpos[3], x = qpos[4], y = qpos[5], z = qpos[6];
  frame[3] = 2 * (w * y - x * z);
  frame[4] = -2 * (w * x + y * z);
  frame[5] = 2 * (x * x + y * y) - 1;
  jointAddresses.forEach((address, index) => {
    frame[6 + index] = qpos[address.qpos] - defaultPose[index];
    frame[27 + index] = qvel[address.dof];
    frame[48 + index] = action[index];
  });
  return frame;
}

export function pushRlJaxMimicHistory(history, frame) {
  history.push(frame);
  if (history.length > RL_JAX_MIMIC_HISTORY) history.shift();
  while (history.length < RL_JAX_MIMIC_HISTORY) history.unshift(history[0]);
  const observation = new Float32Array(RL_JAX_MIMIC_INPUT_SIZE);
  history.forEach((item, index) => observation.set(item, index * RL_JAX_MIMIC_FRAME_DIM));
  return observation;
}

export function appendRlJaxMimicGoal(observation, goal) {
  if (observation.length !== RL_JAX_MIMIC_INPUT_SIZE || goal.length !== RL_JAX_MIMIC_GOAL_SIZE) {
    throw new Error(`Mimic observation/goal size mismatch: ${observation.length}/${goal.length}`);
  }
  observation.set(goal, RL_JAX_MIMIC_PROPRIO_SIZE);
  return observation;
}

export function addRlJaxMimicReferenceResidual(raw, goal, defaultPose, actionScale) {
  if (raw.length !== defaultPose.length || raw.length !== actionScale.length) throw new Error("Mimic action size mismatch");
  const action = new Float32Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) {
    const referenceQ = goal[RL_JAX_MIMIC_REFERENCE_Q_OFFSET + index];
    action[index] = Math.fround(raw[index] + (referenceQ - defaultPose[index]) / actionScale[index]);
  }
  return action;
}
