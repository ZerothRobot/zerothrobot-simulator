// RoboRigo RL-JAX Actor：逐帧拼接，角速度和关节速度不缩放。
// 旧模型为 4×72；三代平地模型为 4×74，在指令后保留相位 sin/cos。
export const RL_JAX_FRAME_DIM = 72;
export const RL_JAX_PHASE_FRAME_DIM = 74;
export const RL_JAX_HISTORY = 4;
export const RL_JAX_INPUT_SIZE = RL_JAX_FRAME_DIM * RL_JAX_HISTORY;

export function buildRlJaxFrame({ qpos, qvel, jointAddresses, defaultPose, command, action, phase = null }) {
  const frameDim = phase ? RL_JAX_PHASE_FRAME_DIM : RL_JAX_FRAME_DIM;
  const jointOffset = phase ? 11 : 9;
  const frame = new Float32Array(frameDim);
  // 与训练 env.obs_frame 一致：自由关节的机身角速度、投影重力、指令、
  // 可选相位、q - defaultQ、原始 qd、上一拍 ODE 积分后的干净动作。
  frame.set(qvel.slice(3, 6), 0);
  const w = qpos[3], x = qpos[4], y = qpos[5], z = qpos[6];
  // 训练 env / flat viewer：projected_gravity = R^T @ [0,0,-1]（取旋转矩阵第三行取负），
  // 不是 R @ [0,0,-1]（第三列）。恒等姿态下两者相同，一旦机身倾斜 x/y 就会反号。
  frame[3] = 2 * (w * y - x * z);
  frame[4] = -2 * (w * x + y * z);
  frame[5] = 2 * (x * x + y * y) - 1;
  frame.set(command, 6);
  if (phase) frame.set(phase, 9);
  jointAddresses.forEach((address, index) => {
    frame[jointOffset + index] = qpos[address.qpos] - defaultPose[index];
    frame[jointOffset + 21 + index] = qvel[address.dof];
    frame[jointOffset + 42 + index] = action[index];
  });
  return frame;
}

export function rlJaxPhase(time, command, recovering = false) {
  // env.gait_state：以完整三维指令的范数判定运动，站立和恢复期间屏蔽相位。
  if (Math.hypot(command[0], command[1], command[2]) < .1 || recovering) return [0, 0];
  const angle = 2 * Math.PI * ((time / .6) % 1);
  return [Math.sin(angle), Math.cos(angle)];
}

export function pushRlJaxHistory(history, frame) {
  history.push(frame);
  if (history.length > RL_JAX_HISTORY) history.shift();
  // 训练 env / flat viewer 的 reset 语义：历史不足时用“最旧帧”向前补齐，
  // 不能用最新帧补位，否则起步阶段的时间序列会变成 [新, 新, 旧, 新]。
  while (history.length < RL_JAX_HISTORY) history.unshift(history[0]);
  const observation = new Float32Array(frame.length * RL_JAX_HISTORY);
  history.forEach((item, index) => observation.set(item, index * frame.length));
  return observation;
}

export function integrateRlJaxAction(raw, previous, dmax, amax) {
  const action = new Float32Array(previous.length);
  for (let index = 0; index < action.length; index += 1) {
    const delta = Math.max(-dmax, Math.min(dmax, raw[index]));
    action[index] = Math.fround(Math.max(-amax, Math.min(amax, previous[index] + delta)));
  }
  return action;
}
