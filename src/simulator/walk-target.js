// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    根据机器人在平面内的位置和朝向计算自动行走指令。
 *    目标进入停止半径后返回到达状态和零速度指令。
 */

export function wrapAngle(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

// 到点半径：0.22 m 对 0.4 m 宽的机器人来说"还差一大步"就停了，改成 8 cm。
// 0.6 m 之外全速，之内按比例减速——不减速的话策略来不及收，会冲过目标再折返振荡。
export const ARRIVAL_RADIUS = 0.08;
export const APPROACH_DISTANCE = 0.6;

export function walkingCommand({ x, y, yaw, targetX, targetY, speed, yawSpeed, arrivalRadius = ARRIVAL_RADIUS, minForward = 0 }) {
  const dx = targetX - x;
  const dy = targetY - y;
  const distance = Math.hypot(dx, dy);
  if (distance <= arrivalRadius) return { arrived: true, distance, vx: 0, vy: 0, yaw: 0 };

  const headingError = wrapAngle(Math.atan2(dy, dx) - yaw);
  // 下限取 0.3 而不是 0.12：速度策略有静差，指令 0.02 m/s 时机器人根本不动，
  // 结果卡在离目标十几厘米的地方"蠕动"。0.3 * 默认 0.2 m/s = 0.06 m/s，能真正收进去。
  const approach = Math.min(1, Math.max(0.3, (distance - arrivalRadius) / APPROACH_DISTANCE));
  let forward = speed * approach * Math.max(0, Math.cos(headingError));
  // 有些策略（如 Mini3 Walk）在低速区间有死区，指令太小就完全不动：
  // 导航末段至少给 minForward，否则永远停在离目标十几厘米的地方。
  if (forward > 0 && minForward > 0) forward = Math.max(forward, minForward);
  const turn = Math.max(-yawSpeed, Math.min(yawSpeed, headingError * 1.8));
  return { arrived: false, distance, vx: forward, vy: 0, yaw: turn };
}
