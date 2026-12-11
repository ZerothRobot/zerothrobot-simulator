// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    地形元素的默认参数、几何描述与 MuJoCo 碰撞盒生成。
 *    编辑状态与渲染、事件处理保留在 Simulator 入口与地形编辑器中。
 */

import * as THREE from "three";

import { TERRAIN_AREA } from "./config.js";
import { tr } from "./i18n.js";

// 默认进场就是足球场（外观与场景卡第一位都对齐它）。
export const terrainState = { kind: "football", seed: 7, height: 0.28, tool: "platform", elements: [], selected: null };
export const terrainLabels = { platform: tr("高台"), stairs: tr("台阶"), ramp: tr("斜坡"), boxes: tr("随机方块"), wall: tr("矮墙") };
export const terrainDefaults = {
  platform: { length: 1.8, width: 1.8, height: .28 },
  wall: { length: 2.5, width: .24, height: .28 },
  stairs: { stepDepth: .28, stepWidth: 1.6, stepHeight: .12, stepCount: 5 },
  ramp: { length: 2.4, width: 1.8, height: .36, slope: 15 },
  boxes: { length: .45, width: .45, height: .08, columns: 3, rows: 5 },
  // 仅为旧存档解析保留；不再暴露梅花桩场景或编辑器入口。
  stones: { length: .28, width: .28, height: .14, columns: 3, rows: 2, gapX: .14, gapY: .32, layout: "aligned" },
};

function seededRandom(seed) {
  let value = (Number(seed) || 1) >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let result = value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function box(x, y, z, sx, sy, sz, yaw = 0, label = tr("障碍")) {
  return { x, y, z, sx, sy, sz, yaw, label };
}

// 闭合楔形：低边位于 z=0，高边达到 height。
export const rampFaces = [0, 1, 2, 3, 5, 4, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 0, 2, 5, 0, 5, 3];

function ramp(x, y, height, sx, sy, yaw = 0, label = tr("斜坡")) {
  return { type: "ramp", x, y, z: height / 2, sx, sy, sz: height / 2, yaw, label };
}

export function rampVertices({ sx, sy, sz }) {
  return [
    -sx, -sy, -sz, sx, -sy, -sz, sx, -sy, sz,
    -sx, sy, -sz, sx, sy, -sz, sx, sy, sz,
  ];
}

// 足球场（借鉴 jumper scenes/football.py 的 1/5 比例思路，缩放到本场地 10x10 内）。
// 广告板只对球固体（独立碰撞通道 BALL_BIT），机器人可穿过；标线/球门纯视觉不碰撞。
export const FOOTBALL_BALL_BIT = 1 << 10;
// 5 x 3.75 m（仍是 4:3，dm_control 贴图按比例贴合、标线不变形）。
// 机器人高 0.67 m，microduck 同样大小的机器人用的是 3x3 m；8x6 太旷，满速横穿要 20 s。
// 比例取自 Booster football 场景（analysis/Booster/football/docs/01）：
// 真实场地 14 x 9 m、门 2.6 x 1.8 x 0.6 m、柱半径 0.05 m、围挡 0.56 x 0.19 m、球 r 0.11 m。
// 本场地长 5 m，尺度 s = 5 / 14 ≈ 0.357，除球以外全部等比缩放，保证"人看比例对"。
export const FOOTBALL = {
  length: 5, width: 3.75, line: 0.015,
  // 中圈半径 1.5 m -> 0.54 m
  circleR: 0.54,
  // 门：不能只按场地比例缩（3:1 缩到 5 m 场地只有 0.31 m 高 = 机器人身高一半，太小）。
  // 采用小场足球的比例：门宽 = 场地宽 x 0.289、门高 = 门宽 x 0.692（同 Booster 14x9 / 2.6x1.8），
  // 于是 0.75 m 高，介于机器人身高（0.67）之上一点，和真实球门比人高的关系一致。
  // 门深 = 门宽 x 0.32（原 0.23 加深到 1.4 倍，网兜空间更接近真实球门）；
  // 柱半径 = 门宽 x 0.0164 / 2（标准柱截面 <= 0.12 m 的比例）。
  goalW: 1.08, goalH: 0.75, goalDepth: 0.35, postR: 0.0089,
  // 网面比门柱内缩一个柱径（避免球卡棱角）
  netInset: 0.008,
  // 围挡保持原来那一版：0.13 高、0.03 厚
  boardH: 0.13, boardT: 0.03,
  // 边线与端线的围挡间距分开：端线要给球门进深（0.21 m）留位置
  boardGap: 0.25, boardGapEnd: 0.80,
  // 球：沿用一直以来的那套（r 0.06 / 0.16 kg / friction 0.6 0.01 0.01 / solref 0.02 1），
  // 是长期跑出来手感最好的一版；参考场地的 0.11 / 0.41 kg 是大球，不适用。
  ballR: 0.06, ballMass: 0.16, ballX: 0.6,
  ballFriction: "0.6 0.01 0.01", ballSolref: "0.02 1",
  // 草地滚动阻力（1/s，0 = 关闭）：MuJoCo 在 condim=3 时完全没有滚动阻力，
  // 实测 2 m/s 出脚后球打滑 0.1 s 就进入纯滚动 1.43 m/s，之后减速度 0.00 m/s²（永不停止）。
  // 每拍按 v *= (1 - k*dt)、ω *= (1 - k*dt) 衰减；实测：
  //   k=1.0 -> 滚 1.41 m / 3.8 s 停（指数衰减曲线）
  //   k=1.6 -> 滚 0.88 m / 2.1 s 停
  // 真实草地 2 m/s 约滚 2~3 m，对应 k≈0.6~0.8；需要更"真"时把这个值调到 0.7。
  ballRollResist: 0,
};
export function footballBoards() {
  const { length, width, boardGap, boardGapEnd, boardH, boardT } = FOOTBALL;
  const ht = boardT / 2;
  const ex = length / 2 + boardGapEnd + ht;   // 端线板（球门后面）中心
  const ey = width / 2 + boardGap + ht;       // 边线板中心
  return [
    box(0, ey, boardH / 2, ex + ht, ht, boardH / 2, 0, tr("广告板")),
    box(0, -ey, boardH / 2, ex + ht, ht, boardH / 2, 0, tr("广告板")),
    box(ex, 0, boardH / 2, ht, ey, boardH / 2, 0, tr("广告板")),
    box(-ex, 0, boardH / 2, ht, ey, boardH / 2, 0, tr("广告板")),
  ];
}
// 球门碰撞体（与视觉同形制）：门柱与横梁挡机器人也挡球；网面只挡球，机器人不会卡在网里。
// 网面用绕 y 轴旋转的厚板表达斜面（标准球门的网是从横梁斜挂到后底），两片窄板做三角侧网。
export function footballGoalGeoms() {
  const { length, goalW, goalH, goalDepth, postR, netInset } = FOOTBALL;
  const hl = length / 2;
  const halfW = goalW / 2;
  const slopeLength = Math.hypot(goalDepth, goalH);
  const slopeAngle = Math.atan2(goalH, goalDepth);
  // 网面要够厚才有"兜球"效果：太薄高速球会在两个接触帧之间直接穿过去
  const netT = 0.03;
  const geoms = [];
  for (const side of [1, -1]) {
    const frontX = side * hl;
    const backX = side * (hl + goalDepth);
    const midX = side * (hl + goalDepth / 2);
    // 斜面绕 y 轴转：side=+1 时向前上方抬起，side=-1 镜像
    const theta = side * slopeAngle;
    const quat = [Math.cos(theta / 2), 0, Math.sin(theta / 2), 0];
    // ---- 门框：挡机器人也挡球 ----
    for (const y of [halfW, -halfW]) {
      geoms.push({ ...box(frontX, y, goalH / 2, postR, postR, goalH / 2, 0, tr("门柱")), isNet: false });
    }
    geoms.push({ ...box(frontX, 0, goalH + postR, postR, halfW, postR, 0, tr("横梁")), isNet: false });
    // ---- 网：只挡球 ----
    geoms.push({ ...box(midX, 0, goalH / 2, slopeLength / 2, halfW - netInset, netT / 2, 0, tr("球网:顶")), quat, isNet: true });
    for (const y of [halfW - netInset, -(halfW - netInset)]) {
      geoms.push({ ...box(midX, y, goalH / 2, slopeLength / 2, netT / 2, goalH * 0.34, 0, tr("球网:侧")), quat, isNet: true });
    }
    geoms.push({ ...box(backX, 0, netT / 2, netT, halfW - netInset, netT / 2, 0, tr("球网:底")), isNet: true });
  }
  return geoms;
}

export function footballBallSpawn() {
  return [FOOTBALL.ballX, 0, FOOTBALL.ballR + 0.002];
}

function randomGridHeights(columns, rows, maxHeight, seed, quantum = .01) {
  const random = seededRandom(seed);
  return Array.from({ length: columns * rows }, () => Math.round(random() * maxHeight / quantum) * quantum);
}

function gridBoxes({ startX, columns, rows = 5, tile = .45, maxHeight, seed, label, quantum = .01 }) {
  const heights = randomGridHeights(columns, rows, maxHeight, seed, quantum);
  const definitions = [];
  for (let col = 0; col < columns; col++) for (let row = 0; row < rows; row++) {
    const height = heights[col * rows + row];
    if (height <= 0) continue; // 零高度格直接露出连续地面，不产生退化碰撞体。
    definitions.push(box(startX + (col + .5) * tile, (row - (rows - 1) / 2) * tile,
      height / 2, tile / 2, tile / 2, height / 2, 0, label));
  }
  return definitions;
}

function mixedCourseBoxes() {
  // 对齐训练课程 L8：台阶 8 cm、方块 6.4 cm、粗糙 2.4 cm、坡度 0.16。
  // 综合赛道使用 1 mm 量化，避免 1 cm 量化把 L8 粗糙地形实际压到最高 2 cm。
  const definitions = [
    ...gridBoxes({ startX: 1.35, columns: 2, maxHeight: .024, seed: terrainState.seed + 101, label: tr("综合·粗糙"), quantum: .001 }),
    ...gridBoxes({ startX: 2.60, columns: 2, maxHeight: .064, seed: terrainState.seed + 202, label: tr("综合·随机方块"), quantum: .001 }),
  ];
  // 三级上、三级下；最后一个下降踏步露出地面，避免零高度碰撞体。
  const stairStart = 3.85, tread = .35;
  const stairTops = [.08, .16, .24, .16, .08];
  stairTops.forEach((top, index) => definitions.push(box(
    stairStart + (index + .5) * tread, 0, top / 2, tread / 2, 1.125, top / 2, 0, tr("综合·台阶"))));
  // 两段 0.8 m 坡道组成 0.128 m 高台，坡度 0.16（约 9.1°），随后回到平地。
  definitions.push(ramp(6.70, 0, .128, .4, 1.125, 0, tr("综合·上坡")));
  definitions.push(ramp(7.50, 0, .128, .4, 1.125, Math.PI, tr("综合·下坡")));
  definitions.push(box(8.30, 0, .04, .08, 1.125, .04, 0, tr("综合·矮墙")));
  return definitions;
}

export function profileBoxes() {
  const height = terrainState.height;
  if (terrainState.kind === "slope") return [ramp(3.8, 0, height, 3.2, 3.2, 0, tr("坡道"))];
  if (terrainState.kind === "football") return [];
  if (terrainState.kind === "stairs") return Array.from({ length: 7 }, (_, index) => {
    const step = index + 1;
    return box(2 + index * 0.62, 0, height * step / 14, 0.31, 1.8, height * step / 14, 0, tr("阶梯"));
  });
  if (terrainState.kind === "boxes") {
    return gridBoxes({ startX: 1.35, columns: 6, maxHeight: .08, seed: terrainState.seed, label: tr("随机方块") });
  }
  if (terrainState.kind === "obstacle_mix") return mixedCourseBoxes();
  return [];
}

export function elementBoxes(element) {
  const { x, y, kind } = element;
  const height = Number.isFinite(element.height) ? element.height : terrainState.height;
  const length = element.length ?? 1.8;
  const width = element.width ?? 1.8;
  const yaw = element.yaw || 0;
  const placedBox = (localX, localY, z, sx, sy, sz, label) => {
    const rotatedX = localX * Math.cos(yaw) - localY * Math.sin(yaw);
    const rotatedY = localX * Math.sin(yaw) + localY * Math.cos(yaw);
    return box(x + rotatedX, y + rotatedY, z, sx, sy, sz, yaw, label);
  };
  if (kind === "stairs") {
    const count = element.stepCount ?? 5, depth = element.stepDepth ?? .28;
    const stepHeight = element.stepHeight ?? .12, stepWidth = element.stepWidth ?? 1.6;
    return Array.from({ length: count }, (_, index) => placedBox(
      (index - (count - 1) / 2) * depth, 0, stepHeight * (index + 1) / 2,
      depth / 2, stepWidth / 2, stepHeight * (index + 1) / 2, tr("台阶")));
  }
  if (kind === "ramp") return [ramp(x, y, height, length / 2, width / 2, yaw)];
  if (kind === "boxes") {
    const columns = element.columns ?? 3, rows = element.rows ?? 5;
    const heights = randomGridHeights(columns, rows, height, element.seed ?? terrainState.seed);
    const definitions = [];
    for (let col = 0; col < columns; col++) for (let row = 0; row < rows; row++) {
      const top = heights[col * rows + row];
      if (top <= 0) continue;
      definitions.push(placedBox((col - (columns - 1) / 2) * length, (row - (rows - 1) / 2) * width,
        top / 2, length / 2, width / 2, top / 2, tr("随机方块")));
    }
    return definitions;
  }
  if (kind === "stones") {
    const columns = element.columns ?? 3, rows = element.rows ?? 2;
    const gapX = element.gapX ?? .14, gapY = element.gapY ?? .32;
    const pitchX = length + gapX, pitchY = width + gapY;
    return Array.from({ length: columns * rows }, (_, index) => {
      const col = index % columns, row = Math.floor(index / columns);
      const offset = element.layout === "staggered" && row % 2 ? pitchX / 2
        : element.layout === "diagonal" ? (row - (rows - 1) / 2) * pitchX / 2 : 0;
      return placedBox((col - (columns - 1) / 2) * pitchX + offset, (row - (rows - 1) / 2) * pitchY,
        height / 2, length / 2, width / 2, height / 2, tr("梅花桩"));
    });
  }
  return [placedBox(0, 0, height / 2, length / 2, width / 2, height / 2, kind === "wall" ? tr("矮墙") : tr("高台"))];
}

// 物理地面比可见地面各方向再外扩 1 m：宁可"走到边上还站得住"，也不要出现
// "画面里还有地面、实际已经掉下去被重置"。外扩量也决定边界线外的安全余量。
export const GROUND_MARGIN = 1;
// 空气墙：沿地面外沿立一圈不可见碰撞体，机器人/球撞上去会被挡住，
// 不会出现"走出地面掉下去再被自动重置"。
export const AIR_WALL_HEIGHT = 0.6;
export const AIR_WALL_THICKNESS = 0.04;

export function airWalls() {
  const halfX = TERRAIN_AREA.x + GROUND_MARGIN;
  const halfY = TERRAIN_AREA.y + GROUND_MARGIN;
  const halfH = AIR_WALL_HEIGHT / 2;
  const halfT = AIR_WALL_THICKNESS / 2;
  return [
    { x: halfX, y: 0, z: halfH, sx: halfT, sy: halfY + halfT, sz: halfH },
    { x: -halfX, y: 0, z: halfH, sx: halfT, sy: halfY + halfT, sz: halfH },
    { x: 0, y: halfY, z: halfH, sx: halfX + halfT, sy: halfT, sz: halfH },
    { x: 0, y: -halfY, z: halfH, sx: halfX + halfT, sy: halfT, sz: halfH },
  ];
}

export function terrainBoxes() {
  // Three.js 地面仅用于显示；显式加入 MuJoCo 碰撞盒，避免机器人在空地或障碍间隙中坠落。
  const halfX = TERRAIN_AREA.x + GROUND_MARGIN;
  const halfY = TERRAIN_AREA.y + GROUND_MARGIN;
  return [box(0, 0, -0.08, halfX, halfY, .08, 0, tr("场地地面")), ...profileBoxes(), ...terrainState.elements.flatMap(elementBoxes)];
}

export function newTerrainElement(kind, x, y) {
  return { kind, x, y, yaw: 0, ...terrainDefaults[kind] };
}

export function normalizeTerrainElement(source) {
  const kind = ({ stepping_stones: "stones", high_wall: "wall" })[source.kind] ?? source.kind;
  const safeKind = terrainDefaults[kind] ? kind : "platform";
  const element = newTerrainElement(safeKind,
    THREE.MathUtils.clamp(Number(source.x) || 0, -TERRAIN_AREA.x, TERRAIN_AREA.x),
    THREE.MathUtils.clamp(Number(source.y) || 0, -TERRAIN_AREA.y, TERRAIN_AREA.y));
  element.yaw = Number.isFinite(Number(source.yaw)) ? Number(source.yaw) : 0;
  const legacyX = Math.max(.05, Number(source.scaleX ?? source.scale_x ?? 1) || 1);
  const legacyY = Math.max(.05, Number(source.scaleY ?? source.scale_y ?? 1) || 1);
  if (safeKind === "stairs") {
    element.stepDepth *= legacyX;
    element.stepWidth *= legacyY;
    if (Number(source.height) > 0) element.stepHeight = Number(source.height) / 5;
  } else {
    element.length *= legacyX;
    element.width *= legacyY;
    if (Number(source.height) > 0) element.height = Number(source.height);
    if (safeKind === "stones" && (source.scaleX !== undefined || source.scaleY !== undefined)) {
      element.gapX *= legacyX;
      element.gapY *= legacyY;
      if (Number(source.height) > 0) element.height = Number(source.height) / 2;
    }
  }
  for (const key of ["length", "width", "height", "stepDepth", "stepWidth", "stepHeight", "stepCount", "slope", "columns", "rows", "gapX", "gapY"]) {
    if (source[key] !== undefined && Number.isFinite(Number(source[key]))) element[key] = Number(source[key]);
  }
  for (const key of ["length", "width", "height", "stepDepth", "stepWidth", "stepHeight"]) {
    if (element[key] !== undefined) element[key] = THREE.MathUtils.clamp(element[key], .02, 10);
  }
  for (const [key, maximum] of [["stepCount", 20], ["columns", 8], ["rows", 8]]) {
    if (element[key] !== undefined) element[key] = THREE.MathUtils.clamp(Math.round(element[key]), 1, maximum);
  }
  for (const key of ["gapX", "gapY"]) if (element[key] !== undefined) element[key] = THREE.MathUtils.clamp(element[key], 0, 5);
  if (["aligned", "staggered", "diagonal"].includes(source.layout)) element.layout = source.layout;
  if (safeKind === "ramp") element.slope = element.height / element.length * 100;
  return element;
}
