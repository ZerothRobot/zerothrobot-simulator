// Copyright (c) 2026-2027 zh
/**
 * 内容：按机器人筛选策略，并判断策略是否允许点击导航。
 */

export function policiesForRobot(policies, robotKey) {
  // hidden 的策略不进下拉（例如 v1.0 单 goal 通道：保留实现与测试，但界面上只留一个"全身动作跟踪"）。
  return Object.entries(policies).filter(([, policy]) => policy.robot === robotKey && !policy.hidden);
}

// 点击导航只依赖策略是否输出速度指令：地形与障碍交给用户自己判断，
// 机器人不会绕障，但目标点在任何场景里都可以设。
export function supportsPointNavigation(policy) {
  return Boolean(policy?.taskType === "velocity");
}
