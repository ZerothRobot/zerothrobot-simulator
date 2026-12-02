// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    Simulator 的机器人、策略与时间步配置。
 *    配置与运行状态分离，便于核对策略观测和关节映射。
 */

export const origoJointNames = ["left_thigh_pitch_joint", "left_thigh_roll_joint", "left_thigh_yaw_joint", "left_knee_joint", "left_ankle_pitch_joint", "left_ankle_roll_joint", "right_thigh_pitch_joint", "right_thigh_roll_joint", "right_thigh_yaw_joint", "right_knee_joint", "right_ankle_pitch_joint", "right_ankle_roll_joint", "torso_joint", "left_arm_pitch_joint", "left_arm_roll_joint", "left_arm_yaw_joint", "left_elbow_pitch_joint", "right_arm_pitch_joint", "right_arm_roll_joint", "right_arm_yaw_joint", "right_elbow_pitch_joint"];
const origoDefaultPose = [-.10, 0, 0, .30, -.20, 0, .10, 0, 0, -.30, .20, 0, 0, -.15, .05, 0, .60, .15, -.05, 0, -.60];
const origoActionScale = origoJointNames.map(name => /thigh_pitch|knee/.test(name) ? .125 : /thigh_roll|thigh_yaw|torso/.test(name) ? .0625 : /ankle/.test(name) ? .25 : 1 / 12);
const origoKp = origoJointNames.map(name => /thigh_pitch|knee/.test(name) ? 100 : /thigh_roll|thigh_yaw|torso/.test(name) ? 80 : /ankle/.test(name) ? 40 : 30);
const origoKd = origoJointNames.map(name => /thigh_pitch|knee/.test(name) ? 3 : /thigh_roll|thigh_yaw|torso/.test(name) ? 2.5 : /ankle/.test(name) ? 1.5 : 1.2);
const origoEffort = origoJointNames.map(name => /thigh_pitch|knee/.test(name) ? 50 : /thigh_roll|thigh_yaw|torso/.test(name) ? 20 : /ankle/.test(name) ? 40 : 10);
const supermimicEffort = origoJointNames.map(name => /thigh_pitch|knee/.test(name) ? 25 : 10);
export const m1EduJointNames = [
  "left_leg_hip_yaw_joint", "left_leg_hip_roll_joint", "left_leg_hip_pitch_joint", "left_leg_knee_pitch_joint", "left_leg_ankle_pitch_joint", "left_leg_ankle_roll_joint",
  "right_leg_hip_yaw_joint", "right_leg_hip_roll_joint", "right_leg_hip_pitch_joint", "right_leg_knee_pitch_joint", "right_leg_ankle_pitch_joint", "right_leg_ankle_roll_joint",
  "left_arm_shoulder_pitch_joint", "left_arm_shoulder_roll_joint", "left_arm_elbow_roll_joint",
  "right_arm_shoulder_pitch_joint", "right_arm_shoulder_roll_joint", "right_arm_elbow_roll_joint",
];
const m1EduDefaultPose = [0, 0, -.261, .523, -.261, 0, 0, 0, -.261, .523, -.261, 0, 0, 0, 0, 0, 0, 0];
const m1EduUniform = Array(m1EduJointNames.length).fill(1);
const m1EduGains = Array(m1EduJointNames.length).fill(50);
const m1EduDamping = Array(m1EduJointNames.length).fill(2);
const m1EduEffort = Array(m1EduJointNames.length).fill(2.3);
export const bridgeJointNames = [
  "left_hip_pitch_joint", "left_hip_roll_joint", "left_hip_yaw_joint", "left_knee_pitch_joint", "left_ankle_pitch_joint", "left_ankle_roll_joint",
  "right_hip_pitch_joint", "right_hip_roll_joint", "right_hip_yaw_joint", "right_knee_pitch_joint", "right_ankle_pitch_joint", "right_ankle_roll_joint",
  "waist_yaw_joint", "left_shoulder_pitch_joint", "left_shoulder_roll_joint", "left_shoulder_yaw_joint", "left_elbow_pitch_joint",
  "right_shoulder_pitch_joint", "right_shoulder_roll_joint", "right_shoulder_yaw_joint", "right_elbow_pitch_joint",
];
const bridgeDefaultPose = [-.2, 0, 0, .4, -.2, 0, -.2, 0, 0, .4, -.2, 0, 0, 0, .25, 0, 1, 0, -.25, 0, 1];
const bridgeKp = [60,45,45,60,50,45,60,45,45,60,50,45,45,30,30,30,30,30,30,30,30];
const bridgeKd = [4.5,4,4,4.5,1.2,1.2,4.5,4,4,4.5,1.2,1.2,4,2,2,2,2,2,2,2,2];
const bridgeEffort = [55,25,25,55,50,50,55,25,25,55,50,50,25,10,10,10,10,10,10,10,10];


export const policies = {
  bridgeCuboi: { robot: "bridge", taskType: "tracking", taskLabel: "全身动作跟踪", name: "Mini3 SuperMimic 全身动作跟踪（int8 量化）", file: "/policies/bridge/tracking/bridge-cuboi-int8.onnx", mode: "bridge", inputSize: 69, goalSize: 520, historyLength: 10, defaultPose: bridgeDefaultPose, actionScale: Array(21).fill(.25), kp: bridgeKp, kd: bridgeKd, effort: bridgeEffort, commandRanges: { vx: [0, 0], vy: [0, 0], yaw: [0, 0] }, commandDefaults: [0, 0, 0], note: "Mini3 v0.3.1（21 自由度）全身动作跟踪；当前加载 int8 动态量化版本（7.8 MB，逐 tick 误差 1.7e-2 rad，静态参考闭环高度差 0.29 mm），仅供演示与性能对比。fp32 原始图（30.8 MB，契约 golden 误差 1.8e-7）仍保留在 public/policies/bridge/tracking/bridge-cuboi.onnx。" },
  m1EduVelocity: { robot: "m1Edu", taskType: "velocity", taskLabel: "速度指令控制", name: "M1-EDU 18 DOF 速度行走", file: "/policies/m1_edu/velocity/m1-edu-18dof.onnx", mode: "m1Edu", inputSize: 235, defaultPose: m1EduDefaultPose, actionScale: m1EduUniform, kp: m1EduGains, kd: m1EduDamping, effort: m1EduEffort, commandRanges: { vx: [-.15, .15], vy: [-.05, .05], yaw: [-.6, .6] }, commandDefaults: [.15, .05, .6], note: "18 维动作；按训练配置缩放速度指令和机身角速度，拼接 47 维帧并保留 5 帧历史。" },
  origoAmp: { robot: "origo", taskType: "velocity", taskLabel: "速度指令控制", name: "Origo AMP 平地行走", file: "/policies/origo/velocity/origo-amp.onnx", inputSize: 360, mode: "origo", defaultPose: origoDefaultPose, actionScale: origoActionScale, kp: origoKp, kd: origoKd, effort: origoEffort, commandRanges: { vx: [-1.5, 1.5], vy: [-.6, .6], yaw: [-1.5, 1.5] }, commandDefaults: [.8, .3, .8], note: "Origo AMP 平地行走；actor 观测按 5 帧、逐观测项拼接，21 维动作使用关节组缩放。" },
  origoSuperMimic: { robot: "origo", taskType: "tracking", taskLabel: "全身动作跟踪", name: "Origo SuperMimic 全身动作跟踪（int8 量化）", file: "/policies/origo/tracking/origo-supermimic-int8.onnx", compressed: true, mode: "supermimic", inputSize: 75, goalSize: 570, historyLength: 10, goalFrames: 10, motionFile: "/motions/origo/tracking/origo-supermimic-samples.json.gz", defaultPose: origoDefaultPose, actionScale: origoActionScale, kp: origoKp, kd: origoKd, effort: supermimicEffort, commandRanges: { vx: [0, 0], vy: [0, 0], yaw: [0, 0] }, commandDefaults: [0, 0, 0], note: "SuperMimic Origo baseline 检查点 94000；使用 10 帧观测历史和 10 帧未来轨迹目标。当前加载 int8 动态量化版本（8.0 MB，真实动作 160 tick 对比 fp32：关节目标峰值 3.9°、RMS 0.64°）。fp32 原始图（31.66 MB）保留在 public/policies/origo/tracking/origo-supermimic.onnx。" },
};

export const robots = {
  bridge: { name: "Bridge · Mini3 · 21 DOF", scene: "robot/bridge/bridge.xml", jointNames: bridgeJointNames, actuatorNames: bridgeJointNames.map(name => `${name}_ctrl`), height: .43625, camera: [1.4, -2.2, 1.05], target: .65, defaultPolicy: "bridgeCuboi" },
  m1Edu: { name: "M1-EDU · 18 DOF", scene: "robot/m1_edu/m1_edu.xml", jointNames: m1EduJointNames, actuatorNames: m1EduJointNames.map(name => name.replace(/_joint$/, "_joint_motor")), height: .275, camera: [1.05, -1.8, .82], target: .42, defaultPolicy: "m1EduVelocity" },
  origo: { name: "Origo · 21 DOF", scene: "robot/origo/origo.xml", jointNames: origoJointNames, actuatorNames: origoJointNames.map(name => name.replace(/_joint$/, "_joint_motor")), height: .40, camera: [1.5, -2.8, 1.35], target: .32, defaultPolicy: "origoAmp" },
};

export const MUJOCO_TIMESTEP = 0.002;
export const POLICY_PHYSICS_STEPS = 10;
export const ORIGO_POLICY_PHYSICS_STEPS = 4;
export const POLICY_DT = MUJOCO_TIMESTEP * POLICY_PHYSICS_STEPS;
export const TERRAIN_AREA = { x: 10, y: 8 };
export const TERRAIN_SLOT_COUNT = 96;
