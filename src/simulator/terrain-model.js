// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    地形元素的默认参数、几何描述与 MuJoCo 碰撞盒生成。
 *    编辑状态与渲染、事件处理保留在 Simulator 入口与地形编辑器中。
 */

import * as THREE from "three";

import { TERRAIN_AREA } from "./config.js";

export const terrainState = { kind: "flat", seed: 7, height: 0.28, tool: "platform", elements: [], selected: null };
export const terrainLabels = { platform: "高台", stairs: "台阶", ramp: "斜坡", stones: "梅花桩", wall: "矮墙" };
export const terrainDefaults = {
  platform: { length: 1.8, width: 1.8, height: .28 },
  wall: { length: 2.5, width: .24, height: .28 },
  stairs: { stepDepth: .28, stepWidth: 1.6, stepHeight: .12, stepCount: 5 },
  ramp: { length: 2.4, width: 1.8, height: .36, slope: 15 },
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

function box(x, y, z, sx, sy, sz, yaw = 0, label = "障碍") {
  return { x, y, z, sx, sy, sz, yaw, label };
}

// 闭合楔形：低边位于 z=0，高边达到 height。
export const rampFaces = [0, 1, 2, 3, 5, 4, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 0, 2, 5, 0, 5, 3];

function ramp(x, y, height, sx, sy, yaw = 0, label = "斜坡") {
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
export const FOOTBALL = {
  length: 8, width: 5.2, line: 0.024, circleR: 0.9,
  goalW: 1.46, goalH: 0.49, boardGap: 0.4, boardH: 0.2, boardT: 0.05,
  ballR: 0.11, ballX: 1.2,
};
export function footballBoards() {
  const { length, width, boardGap, boardH, boardT } = FOOTBALL;
  const ix = length / 2 + boardGap, iy = width / 2 + boardGap, ht = boardT / 2;
  return [
    box(0, iy + ht, boardH / 2, ix + ht, ht, boardH / 2, 0, "广告板"),
    box(0, -(iy + ht), boardH / 2, ix + ht, ht, boardH / 2, 0, "广告板"),
    box(ix + ht, 0, boardH / 2, ht, iy, boardH / 2, 0, "广告板"),
    box(-(ix + ht), 0, boardH / 2, ht, iy, boardH / 2, 0, "广告板"),
  ];
}
export function footballBallSpawn() {
  return [FOOTBALL.ballX, 0, FOOTBALL.ballR + 0.002];
}

export function profileBoxes() {
  const height = terrainState.height;
  if (terrainState.kind === "slope") return [ramp(3.8, 0, height, 3.2, 3.2, 0, "坡道")];
  if (terrainState.kind === "football") return [];
  if (terrainState.kind === "stairs") return Array.from({ length: 7 }, (_, index) => {
    const step = index + 1;
    return box(2 + index * 0.62, 0, height * step / 14, 0.31, 1.8, height * step / 14, 0, "阶梯");
  });
  if (terrainState.kind === "stones") return elementBoxes({ kind: "stones", x: 2.4, y: 0, yaw: 0, length: .3, width: .3, height, columns: 4, rows: 3, gapX: .2, gapY: .34, layout: "staggered" });
  if (terrainState.kind === "obstacle_mix") {
    const random = seededRandom(terrainState.seed);
    const boxes = [];
    while (boxes.length < 10) {
      const x = -TERRAIN_AREA.x + .8 + random() * (TERRAIN_AREA.x * 2 - 1.6);
      const y = -TERRAIN_AREA.y + .8 + random() * (TERRAIN_AREA.y * 2 - 1.6);
      if (Math.hypot(x, y) < 1.05) continue;
      boxes.push(box(x, y, height * (0.35 + random() * 0.45) / 2, 0.18 + random() * 0.24, 0.18 + random() * 0.24, height * (0.35 + random() * 0.45) / 2, 0, "随机障碍"));
    }
    return boxes;
  }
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
      depth / 2, stepWidth / 2, stepHeight * (index + 1) / 2, "台阶"));
  }
  if (kind === "ramp") return [ramp(x, y, height, length / 2, width / 2, yaw)];
  if (kind === "stones") {
    const columns = element.columns ?? 3, rows = element.rows ?? 2;
    const gapX = element.gapX ?? .14, gapY = element.gapY ?? .32;
    const pitchX = length + gapX, pitchY = width + gapY;
    return Array.from({ length: columns * rows }, (_, index) => {
      const col = index % columns, row = Math.floor(index / columns);
      const offset = element.layout === "staggered" && row % 2 ? pitchX / 2
        : element.layout === "diagonal" ? (row - (rows - 1) / 2) * pitchX / 2 : 0;
      return placedBox((col - (columns - 1) / 2) * pitchX + offset, (row - (rows - 1) / 2) * pitchY,
        height / 2, length / 2, width / 2, height / 2, "梅花桩");
    });
  }
  return [placedBox(0, 0, height / 2, length / 2, width / 2, height / 2, kind === "wall" ? "矮墙" : "高台")];
}

export function terrainBoxes() {
  // Three.js 地面仅用于显示；显式加入 MuJoCo 碰撞盒，避免机器人在空地或障碍间隙中坠落。
  return [box(0, 0, -0.08, TERRAIN_AREA.x, TERRAIN_AREA.y, .08, 0, "场地地面"), ...profileBoxes(), ...terrainState.elements.flatMap(elementBoxes)];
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
