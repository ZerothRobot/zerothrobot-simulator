// Copyright (c) 2026-2027 zh
/**
 * 内容：平移相机与 OrbitControls 目标，使指定机器人位置保持在视野中心。
 *
 * follow（可选）：由调用方保存并逐帧更新的跟随状态 { x, y, z, ts, now, tau }。
 * 传了它，相机就不再 1:1 咬住机器人根位置，而是低通跟随（时间常数 tau 秒）：
 * 迈步时骨盆左右晃、上下起伏是步态本身，1:1 传给相机就是整片场地跟着晃；
 * 低通之后相机只跟"往哪走"，倒地 / 起身这种持续变化仍然跟得上。
 * 状态为空（第一次调用，或复位 / 重置镜头之后）时直接对齐，不会从旧位置滑过来。
 */

export function followRobot(camera, orbit, position, verticalOffset = 0, follow = null) {
  if (!camera?.position || !orbit?.target || !position) return;
  let targetX = position.x;
  let targetY = position.y;
  let targetZ = position.z + verticalOffset;
  if (follow) {
    const tau = follow.tau > 0 ? follow.tau : 0;
    const dt = Number.isFinite(follow.ts) && Number.isFinite(follow.now) ? Math.max(0, (follow.now - follow.ts) / 1000) : 0;
    const ratio = tau > 0 && dt > 0 ? 1 - Math.exp(-dt / tau) : 1;
    // 静止时忽略根节点的亚毫米摆动，累计位移超过阈值后仍按时间常数跟随。
    if (dt > 0 && Math.hypot(targetX - follow.x, targetY - follow.y, targetZ - follow.z) < .001) {
      follow.ts = follow.now;
      return;
    }
    follow.x = Number.isFinite(follow.x) ? follow.x + (targetX - follow.x) * ratio : targetX;
    follow.y = Number.isFinite(follow.y) ? follow.y + (targetY - follow.y) * ratio : targetY;
    follow.z = Number.isFinite(follow.z) ? follow.z + (targetZ - follow.z) * ratio : targetZ;
    follow.ts = follow.now;
    targetX = follow.x;
    targetY = follow.y;
    targetZ = follow.z;
  }
  const deltaX = targetX - orbit.target.x;
  const deltaY = targetY - orbit.target.y;
  const deltaZ = targetZ - orbit.target.z;
  if (![deltaX, deltaY, deltaZ].every(Number.isFinite)) return;
  camera.position.x += deltaX;
  camera.position.y += deltaY;
  camera.position.z += deltaZ;
  orbit.target.set(targetX, targetY, targetZ);
}
