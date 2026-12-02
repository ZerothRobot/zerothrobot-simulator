// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    第一人称相机。参考常见 FPS 的做法：相机位置对头部锚点做指数平滑（消除物理步进抖动）、
 *    视角跟随机身朝向但把俯仰限制在 ±80°、地平线不随侧倾翻滚、行走时给一点极轻的上下起伏，
 *    鼠标拖动可以偏头，松开一段时间后自动回正（类似赛车/演示类游戏的 look-around）。
 *
 *    这里只做纯数学（不依赖 three），方便单测；Three 的 Vector3/相机由调用方设置。
 */

export const FPV_FOV = 66;
export const PITCH_LIMIT = (80 * Math.PI) / 180;
// 锚点：眼睛放在模型顶部下方一点、正面外侧一点点，保证不会看到模型内壁。
export const EYE_DROP = 0.06;
export const EYE_CLEARANCE = 0.05;
// 平滑速率（1/s）：越大越跟手。物理 50 Hz、渲染 60 fps 时 12~18 比较合适。
export const POSITION_SMOOTHING = 16;
export const ANGLE_SMOOTHING = 20;
// 偏头回正的延迟与速率。
export const RECENTER_DELAY = 1.2;
export const RECENTER_RATE = 2.2;
// 走路的上下起伏：0.8 cm / 0.35 m/s 即可感知但不会晃眼。
export const BOB_AMPLITUDE = 0.008;
export const BOB_FREQUENCY = 2.1;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const damp = (rate, dt) => 1 - Math.exp(-rate * dt);

export function createFirstPersonCamera() {
  return {
    ready: false,
    position: [0, 0, 0],
    yaw: 0,
    pitch: 0,
    lookYaw: 0,
    lookPitch: 0,
    bobPhase: 0,
    lastLookAt: -Infinity,
    fov: FPV_FOV,
  };
}

/**
 * 鼠标/触摸偏头。dx/dy 是像素位移。
 */
export function lookBy(camera, dx, dy, sensitivity = 0.0032, now = 0) {
  camera.lookYaw = clamp(wrap(camera.lookYaw - dx * sensitivity), -Math.PI, Math.PI);
  camera.lookPitch = clamp(camera.lookPitch - dy * sensitivity, -PITCH_LIMIT, PITCH_LIMIT);
  camera.lastLookAt = now;
}

/** 切换相机模式或换机器人时复位。 */
export function resetFirstPersonCamera(camera) {
  camera.ready = false;
  camera.lookYaw = 0;
  camera.lookPitch = 0;
  camera.bobPhase = 0;
  camera.lastLookAt = -Infinity;
}

/**
 * 每帧更新。
 * @param {object} camera createFirstPersonCamera() 的返回值
 * @param {object} input
 * @param {number} input.dt 秒
 * @param {number[]} input.base 机身位置（世界坐标，Z 向上）
 * @param {number} input.yaw 机身偏航（弧度，绕 Z）
 * @param {number} input.pitch 机身俯仰（弧度）
 * @param {number[]} input.velocity 机身在世界系的速度（m/s）
 * @param {number} input.eyeHeight 眼睛相对机身的高度
 * @param {number} input.eyeForward 眼睛相对机身的前向偏移
 * @param {number} input.now performance.now()
 */
export function updateFirstPersonCamera(camera, input) {
  const { dt, base, yaw, pitch, velocity = [0, 0], eyeHeight = 0.3, eyeForward = 0.3, now = 0 } = input;
  const step = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;

  // 偏头在停止操作一段时间后回正（不是立刻弹回，避免晕）
  if (now - camera.lastLookAt > RECENTER_DELAY * 1000) {
    const decay = damp(RECENTER_RATE, step);
    camera.lookYaw -= camera.lookYaw * decay;
    camera.lookPitch -= camera.lookPitch * decay;
  }

  const speed = Math.hypot(velocity[0], velocity[1]);
  camera.bobPhase += step * BOB_FREQUENCY * (speed > 0.02 ? 1 : 0);
  const bobAmount = clamp(speed / 0.35, 0, 1) * BOB_AMPLITUDE;
  const bob = Math.sin(camera.bobPhase * Math.PI * 2) * bobAmount;

  const forwardX = Math.cos(yaw);
  const forwardY = Math.sin(yaw);
  const target = [
    base[0] + forwardX * eyeForward,
    base[1] + forwardY * eyeForward,
    base[2] + eyeHeight + bob,
  ];

  if (!camera.ready) {
    camera.position = target;
    camera.ready = true;
  } else {
    // 位置平滑：物理步进与渲染帧不同步，直接把相机钉在机身上会抖。
    const alpha = damp(POSITION_SMOOTHING, step);
    camera.position = camera.position.map((value, index) => value + (target[index] - value) * alpha);
  }

  camera.yaw = wrap(yaw + camera.lookYaw);
  // 机身俯仰只带一点点到镜头上：完全跟随会让地平线剧烈起伏。
  camera.pitch = clamp(camera.lookPitch + pitch * 0.25, -PITCH_LIMIT, PITCH_LIMIT);
  return camera;
}

/** 从（Z 向上的）朝向向量取相机注视点，便于直接 camera.lookAt。 */
export function lookTarget(camera, distance = 2) {
  const cos = Math.cos(camera.pitch);
  return [
    camera.position[0] + Math.cos(camera.yaw) * cos * distance,
    camera.position[1] + Math.sin(camera.yaw) * cos * distance,
    camera.position[2] + Math.sin(camera.pitch) * distance,
  ];
}

/**
 * 机身四元数 -> (yaw, pitch)。世界 Z 向上，与 MuJoCo 一致。
 */
export function bodyOrientation(quaternion) {
  const [x, y, z, w] = quaternion;
  const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  const pitch = Math.asin(clamp(2 * (w * y - z * x), -1, 1));
  return { yaw, pitch };
}
