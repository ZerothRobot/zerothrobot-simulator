// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    拖拽施力的纯计算：拖拽方向 + 屏幕拖拽距离 → 外力大小、作用点力矩、箭头长度上限。
 *    抽成独立模块是为了能在 Node 里直接测（MuJoCo 的 xfrc_applied 语义见 tests/drag-force.test.mjs）。
 *
 * 设计：
 *    - 力的大小只看屏幕拖拽距离：拉满 DRAG_GESTURE_PX 像素就是最大外力。这样手感与相机远近无关，
 *      放大缩小画面不会让"同样的手势"变成完全不同的力。
 *    - 力按体重归一：最大外力 = forcePerWeight × 体重。3 kg 的小机器人和 60 kg 的大机器人
 *      得到的是同一种"相对扰动"；forcePerWeight 可以按机器人单独标定（config.js 的 robots[x].drag）。
 *    - 速度限幅：抓取点沿拖拽方向的速度越接近 maxSpeed，施力越小，到上限时不再施力。
 *      没有它，持续施力会把机器人越拽越快直到飞出场外（实测 2.4×体重全力拉 1.2 s 能飞出 3.7 m）。
 *      maxSpeed 也可以按机器人标定：轻的小机器人步幅小、恢复慢，用更低的限速才不会一拽就倒。
 *    - 箭头只用来表示"力有多大"：长度 = 力比例 × 机身高度量级，小机器人不会被长箭头淹没。
 *    - 外力作用在被抓零件上、作用点是抓取点，绕该连杆质心取力矩：抓头拽会抬头，抓脚能拎起来。
 */

export const DRAG_FORCE_PER_WEIGHT = .6;
export const DRAG_MAX_SPEED = 1.2;
export const DRAG_GESTURE_PX = 170;
export const DRAG_ARROW_PER_HEIGHT = .95;
export const DRAG_ARROW_LIMIT = 1.15;
export const MIN_ARROW_LENGTH = .3;
export const DRAG_LEVER_PER_HEIGHT = .15;
export const MIN_LEVER = .03;
export const DRAG_TILT_FULL = .995; // 竖直度以上全额施力（≈5.7°）
export const DRAG_TILT_TAPER = .93; // 竖直度以下不再施力（≈21.6°）
export const DRAG_FALLEN = .5; // 竖直度以下视为倒地（≈60°）
const GRAVITY = 9.81;

// ── 猛拽 = 推倒 ─────────────────────────────────────────────────────────────────
// 持续拖拽永远推不倒它：速度限幅会把力收掉，机器人只会被"牵着走"
// （实测 Roborigo：0.6×体重拖着走，竖直度始终 1.0；加到 2.6×体重照样只是跟着走）。
// 要它倒地，只能是一个短促的冲量：力只作用 SHOVE_SECONDS、不走速度限幅，并且按"绕脚的力矩"标定——
// 抓得越高越容易倒，抓在髋部以下力臂太短就推不倒（只会踉跄一下）。
export const SHOVE_MIN_SPEED = 1100; // px/s：手势慢于它算"牵着走"，不推倒
export const SHOVE_FULL_SPEED = 2000; // px/s：手势快到它就是满力
export const SHOVE_MIN_RAMP = .75; // 刚过阈值也给 75% 的冲量：稍微犹豫的猛拽同样能推倒
export const SHOVE_SECONDS = .11; // 冲量窗口（仿真时间）
export const SHOVE_TORQUE_IMPULSE = 9.5; // N·m·s：能把它推倒的角冲量（标定：8 是临界，9~10 稳倒且位移 < 0.9 m）
export const SHOVE_FORCE_MAX = 2.2; // ×体重：需要的力超过它说明抓得太低，不推
export const SHOVE_COUPLE = 1; // 力偶比例：1 = 抓取点正向 + 脚下反向，净平动为零（原地倒）
export const SHOVE_COOLDOWN = .45; // 两次推倒之间的冷却（仿真秒）

/**
 * 稳定性保护：按机身竖直度（机身 z 轴 · 世界 up，1 = 站直，0 = 躺平）决定外力怎么收。
 * 小机器人被持续推时不会迈步，只会原地硬扛并慢慢倾斜，撑过约 1 秒就再也站不回来
 * （实测 M1-EDU 0.12×体重：竖直度 1.0 → 0.987 → 0.948 → 倒地），所以要在"刚开始倾斜"时就把力收掉。
 * @param {number} upDot 机身竖直度
 * @param {object} [options]
 * @param {number} [options.tiltFull] 竖直度不低于它：全额施力
 * @param {number} [options.tiltTaper] 竖直度不高于它：不再施力（中间线性收力）
 * @param {number} [options.fallen] 竖直度不高于它：视为倒地
 * @param {number} [options.fallenScale] 倒地时外力倍率（× 当前力度系数），保证倒了也拖得动
 * @returns {{scale:number, mode:0|1|2}} scale 乘到外力旋量上；mode 0 = 全额，1 = 倾斜收力，2 = 倒地换力
 */
export function stabilityGuard(upDot, {
  tiltFull = DRAG_TILT_FULL,
  tiltTaper = DRAG_TILT_TAPER,
  fallen = DRAG_FALLEN,
  fallenScale = 1,
} = {}) {
  if (!Number.isFinite(upDot)) return { scale: 1, mode: 0 };
  if (upDot <= fallen) return { scale: fallenScale, mode: 2 };
  // 阈值写反（full ≤ taper）说明配置有问题：保守处理，不施力，也不做除法。
  if (!(tiltFull > tiltTaper)) return { scale: 0, mode: 1 };
  if (upDot >= tiltFull) return { scale: 1, mode: 0 };
  // 收力系数必须夹在 [0, 1]：竖直度低于 tiltTaper 时公式会算出负数，
  // 不夹住就会把外力反向放大（实测出现过 5.66×体重、146 N，把机器人直接甩出场外）。
  const scale = (upDot - tiltTaper) / (tiltFull - tiltTaper);
  return { scale: Math.min(1, Math.max(0, scale)), mode: 1 };
}

/** 箭头最大长度（米）：机身高度的 0.95 倍，封顶 1.15 m，下限 0.3 m。 */
export function arrowMaxFor(height) {
  if (!Number.isFinite(height) || height <= 0) return DRAG_ARROW_LIMIT;
  return Math.min(DRAG_ARROW_LIMIT, Math.max(MIN_ARROW_LENGTH, height * DRAG_ARROW_PER_HEIGHT));
}

/**
 * 力臂上限（米）：机身高度的 0.15 倍，下限 3 cm。
 * 抓取点离连杆质心越远，同样的力拧得越狠；轻连杆会被拧成鞭子把整机甩飞
 * （实测倒地后拖拽出现过 8 m/s 以上的甩飞）。封顶之后"抓头抬头、抓脚拎起"的方向不变，只是拧得有限。
 */
export function leverLimitFor(height) {
  if (!Number.isFinite(height) || height <= 0) return MIN_LEVER;
  return Math.max(MIN_LEVER, height * DRAG_LEVER_PER_HEIGHT);
}

/** 屏幕拖拽距离 → 力比例（0..1）。 */
export function dragRatio(pixels) {
  if (!Number.isFinite(pixels) || pixels <= 0) return 0;
  return Math.min(1, pixels / DRAG_GESTURE_PX);
}

/**
 * 手势速度（px/s）→ 推倒冲量的力度系数（0..1）。慢于 minSpeed 返回 0：那是"牵着走"，不是推倒。
 * 过阈值后从 SHOVE_MIN_RAMP 线性涨到 1：轻甩踉跄、猛甩倒地，中间有手感梯度。
 */
export function shoveRamp(speed, { minSpeed = SHOVE_MIN_SPEED, fullSpeed = SHOVE_FULL_SPEED } = {}) {
  if (!Number.isFinite(speed) || speed < minSpeed) return 0;
  const span = fullSpeed - minSpeed;
  if (!(span > 0)) return 1;
  const t = Math.min(1, (speed - minSpeed) / span);
  return SHOVE_MIN_RAMP + (1 - SHOVE_MIN_RAMP) * t;
}

/**
 * 推倒冲量要多大（牛顿）。
 * 按角冲量标定：力矩 = 力 × 力臂（抓取点离地高度），所以抓得越高需要的力越小。
 * 需要的力超过 forceMax × 体重（抓得太低）时返回 0——这一下推不倒，不施力。
 * @param {object} options
 * @param {number} options.speed 手势速度（px/s）
 * @param {number} options.lever 抓取点离地高度（米）
 * @param {number} options.weight 机器人体重（N）
 * @returns {number} 冲量期间的力（N）；0 = 不推
 */
export function shoveForce({
  speed,
  lever,
  weight,
  minSpeed = SHOVE_MIN_SPEED,
  fullSpeed = SHOVE_FULL_SPEED,
  seconds = SHOVE_SECONDS,
  torqueImpulse = SHOVE_TORQUE_IMPULSE,
  forceMax = SHOVE_FORCE_MAX,
} = {}) {
  const ramp = shoveRamp(speed, { minSpeed, fullSpeed });
  if (!(ramp > 0) || !(weight > 0) || !(lever > 0) || !(seconds > 0)) return 0;
  const force = (torqueImpulse * ramp) / (lever * seconds);
  return force > forceMax * weight ? 0 : force;
}

/** 机器人总质量：排除 world（body 0）与足球——足球是独立的 free body，不该算进"体重"。 */
export function robotMass(model, ballBodyName = "soccer_ball") {
  if (!model) return 0;
  let ballBody = -1;
  try {
    const id = model.body(ballBodyName)?.id;
    if (Number.isInteger(id)) ballBody = id;
  } catch {
    // 非足球场景没有这个 body：保持 -1，"除 world 外的都是机器人"依然成立。
  }
  let mass = 0;
  for (let body = 1; body < model.nbody; body += 1) {
    if (body === ballBody) continue;
    mass += model.body_mass[body] || 0;
  }
  return mass;
}

/** 机器人体重（牛顿）。 */
export function robotWeight(model, ballBodyName) {
  return robotMass(model, ballBodyName) * GRAVITY;
}

/**
 * 拖拽 → 外力（world 系）。
 * @param {{x:number,y:number,z:number}} direction 单位方向（世界系）
 * @param {number} ratio 力比例 0..1（由 dragRatio 得到）
 * @param {number} weight 机器人体重（N）
 * @param {{x:number,y:number,z:number,ratio:number,limiter:number}} out 复用对象，避免每拍分配
 * @param {object} [options]
 * @param {number} [options.forcePerWeight] 最大外力 = 该系数 × 体重（按机器人标定）
 * @param {number} [options.maxSpeed] 速度限幅上限（m/s，按机器人标定，缺省 DRAG_MAX_SPEED）
 * @param {number} [options.approachSpeed] 抓取点沿拖拽方向的速度（m/s），用于速度限幅
 * @returns {number} 实际施力比例 0..1
 */
export function dragForce(direction, ratio, weight, out, {
  forcePerWeight = DRAG_FORCE_PER_WEIGHT,
  maxSpeed = DRAG_MAX_SPEED,
  approachSpeed = 0,
} = {}) {
  out.x = 0; out.y = 0; out.z = 0; out.ratio = 0; out.limiter = 1;
  const clamped = Math.min(1, Math.max(0, ratio));
  if (!(clamped > 0) || !(weight > 0) || !(forcePerWeight > 0)) return 0;
  const speedLimit = maxSpeed > 0 ? maxSpeed : DRAG_MAX_SPEED;
  // 速度限幅：approachSpeed ≥ speedLimit 时不再施力，反向运动（被拽回来）时全额施力。
  const limiter = approachSpeed >= speedLimit ? 0 : 1 - Math.max(0, approachSpeed) / speedLimit;
  const strength = clamped * forcePerWeight * weight * limiter;
  out.x = direction.x * strength;
  out.y = direction.y * strength;
  out.z = direction.z * strength;
  out.ratio = clamped;
  out.limiter = limiter; // 读数据此提示"限速中"：满拉时实际力往往远小于手势想要的力
  return clamped;
}

/**
 * 作用在 point（world）上的力 force，换算成绕质心 com 的 6D 旋量（MuJoCo xfrc_applied 的布局：
 * 前三维是力，后三维是绕该连杆质心的力矩）。
 * @param {{x:number,y:number,z:number}} force
 * @param {{x:number,y:number,z:number}} point
 * @param {{x:number,y:number,z:number}} com 连杆质心（data.xipos 的三连）
 * @param {Float64Array|number[]} out 长度 6
 * @param {number} [leverLimit] 力臂上限（米）：超过就把力臂按比例收短，力矩方向不变。默认不封顶。
 */
export function wrenchAt(force, point, com, out, leverLimit = Infinity) {
  let rx = point.x - com.x;
  let ry = point.y - com.y;
  let rz = point.z - com.z;
  if (Number.isFinite(leverLimit) && leverLimit > 0) {
    const lever = Math.hypot(rx, ry, rz);
    if (lever > leverLimit) {
      const scale = leverLimit / lever;
      rx *= scale; ry *= scale; rz *= scale;
    }
  }
  out[0] = force.x;
  out[1] = force.y;
  out[2] = force.z;
  out[3] = ry * force.z - rz * force.y;
  out[4] = rz * force.x - rx * force.z;
  out[5] = rx * force.y - ry * force.x;
  return out;
}

/**
 * 抓取点的世界速度 = 质心速度 + ω × (point − 质心)。
 * cvel 由 mujoco.mj_comVel 填充，布局是每 body 6 个：角速度（世界系）+ 质心线速度（世界系）。
 * @param {ArrayLike<number>} cvel data.cvel
 * @param {number} bodyId
 * @param {{x:number,y:number,z:number}} com
 * @param {{x:number,y:number,z:number}} point
 * @param {{x:number,y:number,z:number}} out
 */
export function pointVelocity(cvel, bodyId, com, point, out) {
  const base = bodyId * 6;
  const wx = cvel[base], wy = cvel[base + 1], wz = cvel[base + 2];
  const rx = point.x - com.x, ry = point.y - com.y, rz = point.z - com.z;
  out.x = cvel[base + 3] + (wy * rz - wz * ry);
  out.y = cvel[base + 4] + (wz * rx - wx * rz);
  out.z = cvel[base + 5] + (wx * ry - wy * rx);
  return out;
}
