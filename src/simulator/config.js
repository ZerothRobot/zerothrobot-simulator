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
// RL-JAX flat-posture 的训练契约，不能与内置 AMP 的默认姿态和关节缩放混用。
const rlJaxDefaultPose = [-.10, -.02, 0, .30, -.20, .025, .10, .02, 0, -.30, .20, -.025, 0, -.15, .05, 0, .60, .15, -.05, 0, -.60];
const rlJaxActionScale = [.125, .125, .0625, .125, .25, .25, .125, .125, .0625, .125, .25, .25, .0625, .08333329856395721, .08333329856395721, .08333329856395721, .08333329856395721, .08333329856395721, .08333329856395721, .08333329856395721, .08333329856395721];
const rlJaxKp = [100, 100, 80, 100, 40, 40, 100, 100, 80, 100, 40, 40, 80, 30, 30, 30, 30, 30, 30, 30, 30];
const rlJaxKd = [3, 3, 2.5, 3, 1.5, 1.5, 3, 3, 2.5, 3, 1.5, 1.5, 2.5, 1.2000000476837158, 1.2000000476837158, 1.2000000476837158, 1.2000000476837158, 1.2000000476837158, 1.2000000476837158, 1.2000000476837158, 1.2000000476837158];
const rlJaxEffort = [25, 25, 10, 25, 10, 10, 25, 25, 10, 25, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10];
const rlJaxActuatorNames = origoJointNames.map(name => name.replace(/_joint$/, ""));
const rlJaxFrictionStatic = rlJaxKp.map(kp => kp === 100 ? .5099999904632568 : .1459999978542328);
const rlJaxFrictionDynamic = rlJaxKp.map(kp => kp === 100 ? .04320000112056732 : .03060000017285347);
const rlJaxPeakSpeed = Array(21).fill(10.471975326538086);
// flat 训练契约（roborigo_rl_jax/env.py）：腿部 170 rpm、其余 210 rpm，分组与 rlJaxKp 相同。
const rlJaxNoLoadSpeed = rlJaxKp.map(kp => kp === 100 ? 17.802358358262333 : 21.991148575128552);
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


import {
  BRIDGE_WALK_DEFAULT_POSE,
  BRIDGE_WALK_INPUT_SIZE,
} from "./bridge-walk.js";
import { BRIDGE_MOTION_GOAL_INPUTS } from "./bridge-motion.js";

// Mini3 四动作：同一份权重 + 四份参考动作。
// Mini3 四动作：一份权重 + 四段参考动作，界面上一栏（策略 + 动作下拉 + 参考虚影）。
const BRIDGE_MOTIONS = [
  { id: "mengguwu", title: "蒙古舞", seconds: 40, note: "固定时延与随机时延均通过。" },
  { id: "breaking", title: "霹雳舞", seconds: 46, note: "固定时延与随机时延均通过。" },
  { id: "backflip", title: "后空翻", seconds: 13, note: "能翻过去并落地站住，落地瞬间手臂触地。" },
  { id: "backtuck", title: "团身后空翻", seconds: 12, note: "能跑完整段并站稳，翻转角与参考的偏差比上一版小。" },
];

const bridgeMotionPolicies = () => ({
  bridgeMotion: {
    robot: "bridge", taskType: "tracking", taskLabel: "全身动作跟踪",
    label: "全身动作跟踪", name: "四动作",
    file: "/policies/bridge/motion/bridge-motion-int8.onnx",
    mode: "bridgeMotion", inputSize: 690, historyInputName: "obs_hist",
    goalInputs: BRIDGE_MOTION_GOAL_INPUTS,
    motions: BRIDGE_MOTIONS.map((motion) => ({ ...motion, file: `/motions/bridge/${motion.id}.json.gz` })),
    defaultPose: bridgeDefaultPose, actionScale: Array(21).fill(.25),
    kp: bridgeKp, kd: bridgeKd, effort: bridgeEffort,
    commandRanges: { vx: [0, 0], vy: [0, 0], yaw: [0, 0] }, commandDefaults: [0, 0, 0],
    // 部署说明的固定时延工况：IMU 20 ms（1 拍）、电机 8 ms（2 ms × 4 子步）
    imuDelayTicks: 1, motorDelaySteps: 4,
    ankleTorqueLimit: 25,
    note: "Cuboi SuperMimic 第 29642 步（小地形微调），robot-policy-onnx v1.1：观测 690（10 帧 × 69）+ 5 个参考张量，输出 raw_action，目标 = 默认角 + 0.25 × raw；参考 50 Hz 播放、末帧保持；参考根姿态已按首帧归一化。int8 动态量化（8.2 MB，per-channel），对 fp32 的偏差 rms 0.8~1.4e-2 rad。",
  },
});

export const policies = {
  // v1.0 单 goal 通道（69 维观测 + 520 维 Cuboi 参考特征）。界面上隐藏：
  // 参考特征生成器不在交付包里，这条通道只能喂占位参考，用户不必看到；
  // 但实现与 golden 测试保留，用于回归与将来接 Cuboi 特征。
  bridgeCuboi: { robot: "bridge", taskType: "tracking", taskLabel: "全身动作跟踪", label: "全身动作跟踪（v1.0 通道）", hidden: true, name: "Mini3 SuperMimic v1.0 通道", file: "/policies/bridge/tracking/bridge-cuboi-int8.onnx", mode: "bridge", inputSize: 69, goalSize: 520, historyLength: 10, defaultPose: bridgeDefaultPose, actionScale: Array(21).fill(.25), kp: bridgeKp, kd: bridgeKd, effort: bridgeEffort, commandRanges: { vx: [0, 0], vy: [0, 0], yaw: [0, 0] }, commandDefaults: [0, 0, 0], note: "Mini3 v0.3.1（21 自由度）v1.0 契约通道：观测 690 + 单 goal 520（interleaved 52/帧）。int8 图 7.8 MB；fp32 原件仍在 public/policies/bridge/tracking/bridge-cuboi.onnx。" },
  // OpenBridge / Mini3 Walk（板卡权重 sdk_98_01.onnx，SHA-256 abf0e7c5…）。
  // 观测 72 维单帧堆 10 帧 = 720；动作 21 维模型序，target = 默认角 + 0.25 * clip(action)。
  // 模型序与仿真器关节序不同（腰部在物理序第 16 位），换算在 bridge-walk.js。
  bridgeWalk: { robot: "bridge", taskType: "velocity", taskLabel: "速度指令控制", label: "速度跟踪", name: "Mini3 Walk 速度跟踪（98_01）", file: "/policies/bridge/walk/bridge-walk-98-01.onnx", mode: "bridgeWalk", inputSize: BRIDGE_WALK_INPUT_SIZE, defaultPose: BRIDGE_WALK_DEFAULT_POSE, actionScale: Array(21).fill(.25), kp: bridgeKp, kd: bridgeKd, effort: bridgeEffort, commandRanges: { vx: [-.35, .35], vy: [-.2, .2], yaw: [-.6, .6] }, commandDefaults: [.25, .2, .5], navMinForward: .2, note: "限幅按 20 s 长跑实测定的：vx < 0.18 完全不动（死区），0.32/0.35 稳定（实际 0.28/0.30，偏航漂移 <1°/s），0.38 起步态崩掉（实际掉到 0.19，偏航 −8.9°/s，等于原地画圈）；所以上限 0.35、默认 0.25。yaw > 0.75 会反着转（0.8 实测 −0.82），限 ±0.6；vy 跟踪极弱（0.3 只出 0.05），限 ±0.2。导航末段用 navMinForward 0.2 越过死区。2026-11-20 板卡 Walk 权重（2.15 MB，SHA-256 abf0e7c5…，与部署包一致）。观测 72 维单帧堆 10 帧；速度量纲为物理单位（缩放均为 1），整帧裁剪 ±100；指令范围 vx −0.4~0.5、vy ±0.3、yaw ±1。默认站姿比 SuperMimic 更深（髋 −0.4、膝 0.8）。" },
  // Mini3 四动作（Cuboi SuperMimic 29642 小地形微调，robot-policy-onnx v1.1）：
  // 观测 690 与 bridge 相同，参考拆成 5 个张量，动作来自 motions/<动作>.json.gz。
  // 四个动作共用同一份 policy.onnx（实测四份权重功能等价，误差 ≤ 8.3e-7）。
  ...bridgeMotionPolicies(),
  m1EduVelocity: { robot: "m1Edu", taskType: "velocity", taskLabel: "速度指令控制", label: "速度跟踪", name: "M1-EDU 18 DOF 速度跟踪", file: "/policies/m1_edu/velocity/m1-edu-18dof.onnx", mode: "m1Edu", inputSize: 235, defaultPose: m1EduDefaultPose, actionScale: m1EduUniform, kp: m1EduGains, kd: m1EduDamping, effort: m1EduEffort, commandRanges: { vx: [-.3, .3], vy: [-.12, .12], yaw: [-.8, .8] }, commandDefaults: [.2, .06, .5], note: "18 维动作；按训练配置缩放速度指令和机身角速度，拼接 47 维帧并保留 5 帧历史。限幅按实测定：vx 0.2/0.3 稳定（8 s 前进 1.13 m），0.4 在 2.3 s 摔倒，故上限 0.3。" },
  origoRlJaxPosture: { robot: "origo", taskType: "velocity", taskLabel: "速度指令控制", label: "速度跟踪", name: "RoboRigo RL-JAX（0319 / it 82250）", file: "/policies/origo/velocity/origo-rl-jax-posture-18300.onnx", jsManifest: "/policies/origo/velocity/origo-rl-jax-scratch-82250.json", jsWeights: "/policies/origo/velocity/origo-rl-jax-scratch-82250.bin", scene: "robot/origo_rl_jax/scene.xml", actuatorNames: rlJaxActuatorNames, inputSize: 288, historyLength: 4, mode: "rlJax", positionActuator: true, spawnHeight: .3617, defaultPose: rlJaxDefaultPose, actionScale: rlJaxActionScale, kp: rlJaxKp, kd: rlJaxKd, effort: rlJaxEffort, frictionStatic: rlJaxFrictionStatic, frictionDynamic: rlJaxFrictionDynamic, frictionVelocity: .01, peakSpeed: rlJaxPeakSpeed, noLoadSpeed: rlJaxNoLoadSpeed, ode: { dmax: 3.240000009536743, amax: 20 }, commandRanges: { vx: [-1, 1], vy: [-.6, .6], yaw: [-.8, .8] }, commandDefaults: [.8, .3, .8], note: "Roborigo 默认平地与地形策略：terrain-privileged-wm-critic-scratch-12h-v1 0319.npz（it=82250，averaged Actor）。收敛后全段综合优选，五条日志平滑指标：平均 L8.67、成功到边 72.8%、跌倒 18.3%、lin 0.572、ang 0.453、直立 97.0%。盲 Actor 保持 288 维；4 帧 × 72 维观测、观测归一化、BF16 输入舍入、ODE 动作积分。JS 前向与 JAX 最大误差 2.38e-7。执行器腿 170 rpm、其余 210 rpm。" },
  origoAmp: { robot: "origo", taskType: "velocity", taskLabel: "速度指令控制", label: "旧 AMP 速度跟踪", hidden: true, name: "Roborigo AMP 速度跟踪（旧）", file: "/policies/origo/velocity/origo-amp.onnx", inputSize: 360, mode: "origo", defaultPose: origoDefaultPose, actionScale: origoActionScale, kp: origoKp, kd: origoKd, effort: origoEffort, commandRanges: { vx: [-1, 1], vy: [-.6, .6], yaw: [-.8, .8] }, commandDefaults: [.8, .3, .8], note: "Origo AMP 速度跟踪；actor 观测按 5 帧、逐观测项拼接，21 维动作使用关节组缩放。" },
  origoSuperMimic: { robot: "origo", taskType: "tracking", taskLabel: "全身动作跟踪", label: "全身动作跟踪", name: "Roborigo SuperMimic 全身动作跟踪（int8 量化）", file: "/policies/origo/tracking/origo-supermimic-int8.onnx", compressed: true, mode: "supermimic", inputSize: 75, goalSize: 570, historyLength: 10, goalFrames: 10, motionFile: "/motions/origo/tracking/origo-supermimic-samples.json.gz", defaultPose: origoDefaultPose, actionScale: origoActionScale, kp: origoKp, kd: origoKd, effort: supermimicEffort, commandRanges: { vx: [0, 0], vy: [0, 0], yaw: [0, 0] }, commandDefaults: [0, 0, 0], note: "SuperMimic Origo baseline 检查点 94000；使用 10 帧观测历史和 10 帧未来轨迹目标。当前加载 int8 动态量化版本（8.0 MB，真实动作 160 tick 对比 fp32：关节目标峰值 3.9°、RMS 0.64°）。fp32 原始图（31.66 MB）保留在 public/policies/origo/tracking/origo-supermimic.onnx。" },
};

export const robots = {
  bridge: { label: "Bridge", name: "Bridge · 21 自由度", scene: "robot/bridge/bridge.xml", jointNames: bridgeJointNames, actuatorNames: bridgeJointNames.map(name => `${name}_ctrl`), height: .43625, camera: [1.4, -2.2, 1.05], target: .65, defaultPolicy: "bridgeWalk" },
  m1Edu: { label: "M1-EDU", name: "M1-EDU · 18 自由度", scene: "robot/m1_edu/m1_edu.xml", jointNames: m1EduJointNames, actuatorNames: m1EduJointNames.map(name => name.replace(/_joint$/, "_joint_motor")), height: .275, camera: [1.05, -1.8, .82], target: .42, defaultPolicy: "m1EduVelocity" },
  origo: { label: "Roborigo", name: "Roborigo · 21 自由度", scene: "robot/origo/origo.xml", jointNames: origoJointNames, actuatorNames: origoJointNames.map(name => name.replace(/_joint$/, "_joint_motor")), height: .40, camera: [1.5, -2.8, 1.35], target: .32, defaultPolicy: "origoRlJaxPosture" },
};

export const MUJOCO_TIMESTEP = 0.002;
export const POLICY_PHYSICS_STEPS = 10;
export const ORIGO_POLICY_PHYSICS_STEPS = 4;
export const POLICY_DT = MUJOCO_TIMESTEP * POLICY_PHYSICS_STEPS;
export const TERRAIN_AREA = { x: 10, y: 8 };
export const TERRAIN_SLOT_COUNT = 96;
