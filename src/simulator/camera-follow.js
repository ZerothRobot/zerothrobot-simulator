// Copyright (c) 2026-2027 zh
/**
 * 内容：平移相机与 OrbitControls 目标，使指定机器人位置保持在视野中心。
 */

export function followRobot(camera, orbit, position, verticalOffset = 0) {
  if (!camera?.position || !orbit?.target || !position) return;
  const deltaX = position.x - orbit.target.x;
  const deltaY = position.y - orbit.target.y;
  const deltaZ = position.z + verticalOffset - orbit.target.z;
  if (![deltaX, deltaY, deltaZ].every(Number.isFinite)) return;
  camera.position.x += deltaX;
  camera.position.y += deltaY;
  camera.position.z += deltaZ;
  orbit.target.set(position.x, position.y, position.z + verticalOffset);
}
