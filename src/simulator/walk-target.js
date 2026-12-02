// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    根据机器人在平面内的位置和朝向计算自动行走指令。
 *    目标进入停止半径后返回到达状态和零速度指令。
 */

export function wrapAngle(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

export function walkingCommand({ x, y, yaw, targetX, targetY, speed, yawSpeed, arrivalRadius = 0.22 }) {
  const dx = targetX - x;
  const dy = targetY - y;
  const distance = Math.hypot(dx, dy);
  if (distance <= arrivalRadius) return { arrived: true, distance, vx: 0, vy: 0, yaw: 0 };

  const headingError = wrapAngle(Math.atan2(dy, dx) - yaw);
  const approach = Math.min(1, Math.max(0.18, distance));
  const forward = speed * approach * Math.max(0, Math.cos(headingError));
  const turn = Math.max(-yawSpeed, Math.min(yawSpeed, headingError * 1.8));
  return { arrived: false, distance, vx: forward, vy: 0, yaw: turn };
}
