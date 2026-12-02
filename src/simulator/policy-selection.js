// Copyright (c) 2026-2027 zh
/**
 * 内容：按机器人筛选策略，并判断策略是否允许双击导航。
 */

export function policiesForRobot(policies, robotKey) {
  return Object.entries(policies).filter(([, policy]) => policy.robot === robotKey);
}

export function supportsPointNavigation(policy, terrain) {
  return Boolean(policy?.taskType === "velocity" && terrain.kind === "flat" && terrain.elements.length === 0);
}
