// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验 Simulator 的机器人与策略配置契约。
 *    在浏览器创建引擎前发现默认策略、维度和控制参数不一致。
 */

const commandAxes = ["vx", "vy", "yaw"];
const requiredPolicyVectors = ["defaultPose", "actionScale", "kp", "kd", "effort"];
const positiveInteger = (value) => Number.isInteger(value) && value > 0;
const finiteVector = (value, length) => Array.isArray(value) && value.length === length && value.every(Number.isFinite);

export function validateSimulatorCatalog(robots, policies) {
  const errors = [];

  for (const [robotKey, robot] of Object.entries(robots)) {
    const label = `robots.${robotKey}`;
    const jointNames = robot.jointNames;
    if (!Array.isArray(jointNames) || !jointNames.length || jointNames.some((name) => typeof name !== "string" || !name)) {
      errors.push(`${label}.jointNames must contain non-empty names`);
      continue;
    }
    if (new Set(jointNames).size !== jointNames.length) errors.push(`${label}.jointNames contains duplicates`);
    if (!Array.isArray(robot.actuatorNames) || robot.actuatorNames.length !== jointNames.length || robot.actuatorNames.some((name) => typeof name !== "string" || !name)) {
      errors.push(`${label}.actuatorNames must match jointNames`);
    }
    if (typeof robot.scene !== "string" || !robot.scene.startsWith("robot/")) errors.push(`${label}.scene must reference a robot asset`);
    const defaultPolicy = policies[robot.defaultPolicy];
    if (!defaultPolicy) errors.push(`${label}.defaultPolicy references a missing policy`);
    else if (defaultPolicy.robot !== robotKey) errors.push(`${label}.defaultPolicy references another robot`);
  }

  for (const [policyKey, policy] of Object.entries(policies)) {
    const label = `policies.${policyKey}`;
    const robot = robots[policy.robot];
    if (!robot) {
      errors.push(`${label}.robot references a missing robot`);
      continue;
    }
    const jointCount = robot.jointNames.length;
    if (!positiveInteger(policy.inputSize)) errors.push(`${label}.inputSize must be a positive integer`);
    if (!new Set(["tracking", "velocity"]).has(policy.taskType)) errors.push(`${label}.taskType must be tracking or velocity`);
    if (typeof policy.mode !== "string" || !policy.mode) errors.push(`${label}.mode is required`);
    if (typeof policy.file !== "string" || !policy.file.startsWith("/policies/")) errors.push(`${label}.file must reference a policy asset`);

    for (const vector of requiredPolicyVectors) {
      if (!finiteVector(policy[vector], jointCount)) errors.push(`${label}.${vector} must contain ${jointCount} finite values`);
    }
    if (!Array.isArray(policy.commandDefaults) || policy.commandDefaults.length !== commandAxes.length || !policy.commandDefaults.every(Number.isFinite)) {
      errors.push(`${label}.commandDefaults must contain three finite values`);
    }
    for (const axis of commandAxes) {
      const range = policy.commandRanges?.[axis];
      if (!finiteVector(range, 2) || range[0] > range[1]) errors.push(`${label}.commandRanges.${axis} must be an ordered finite pair`);
    }
    if (Array.isArray(policy.commandDefaults) && policy.commandDefaults.length === commandAxes.length && policy.commandDefaults.every(Number.isFinite)) {
      for (const [index, axis] of commandAxes.entries()) {
        const range = policy.commandRanges?.[axis];
        if (finiteVector(range, 2) && (policy.commandDefaults[index] < range[0] || policy.commandDefaults[index] > range[1])) {
          errors.push(`${label}.commandDefaults.${axis} must be within its range`);
        }
      }
    }
    if (["bridge", "supermimic", "rlJaxMimic"].includes(policy.mode)) {
      if (!positiveInteger(policy.historyLength)) errors.push(`${label}.historyLength must be a positive integer`);
      if (!positiveInteger(policy.goalSize)) errors.push(`${label}.goalSize must be a positive integer`);
    }
    if (policy.mode === "supermimic" && !positiveInteger(policy.goalFrames)) errors.push(`${label}.goalFrames must be a positive integer`);
  }

  return errors;
}

export function assertSimulatorCatalog(robots, policies) {
  const errors = validateSimulatorCatalog(robots, policies);
  if (errors.length) throw new Error(`Simulator configuration is invalid:\n- ${errors.join("\n- ")}`);
}
