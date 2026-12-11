#!/usr/bin/env node
// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    把 M1-EDU 动作跟踪的参考帧打包成 public/motions/m1/<slug>.json.gz。
 *    资产是策略直接吃的 46 列 goal 帧（帧优先），运行时不再二次推导。
 *
 * 数据来源（按优先级）：
 *    1. reference_xiufu/*.npy —— 训练导出的 goal 帧，直接用（零推导误差，且是修复版）。
 *    2. dance (copy)/*.npz    —— 没有同名 npy 的片段，按逐列核对过的约定推导 46 列。
 *    加 --dance-only 则完全不用 npy，12 段全部从 dance (copy) 的 npz 推导（此时没有
 *    Mini1_B_SpiralDance_from1280 与 stand_home_10s，这两段只有 npy）。
 *
 * 推导约定（与 npy 逐列比对确认，见 --verify）：
 *    0..17  joint_pos − 训练默认角      18..35 joint_vel
 *    36..38 R_baseᵀ·(0,0,−1)           39..41 R_baseᵀ·ω_world
 *    42..44 Rz(−yaw)·v_world（偏航系）   45    base_link 世界 z
 *    根机体 = body_names 里的 base_link，四元数取 body_quat_w 的 wxyz。
 *
 * 用法：
 *    node scripts/pack-m1-reference.mjs [--ref <目录>] [--dance <目录>] [--out <目录>] [--dance-only] [--verify]
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync, inflateRawSync } from "node:zlib";

import {
  M1_TRACK_DEFAULT_POSE,
  M1_TRACK_FPS,
  M1_TRACK_GOAL_FRAME,
  M1_TRACK_POLICY_JOINT_NAMES,
} from "../src/simulator/m1-tracking.js";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const REF_DIR = resolve(flag("--ref", "C:\\Users\\admin\\Downloads\\reference_xiufu"));
const DANCE_DIR = resolve(flag("--dance", "C:\\Users\\admin\\Downloads\\dance (copy)"));
const OUT_DIR = resolve(flag("--out", "public/motions/m1"));
const VERIFY = args.includes("--verify");
const DANCE_ONLY = args.includes("--dance-only");

const TITLES = {
  "13_15_laugh": "大笑",
  "13_15_laugh_A": "大笑 A",
  "13_15_laugh_B": "大笑 B",
  "kneel_single_right": "单膝下跪",
  "marking time L23_Skeleton0": "原地踏步",
  "Mini1_B_DadDance": "爸爸舞",
  "Mini1_B_SpiralDance": "螺旋舞",
  "Mini1_B_SpiralDance_from1280": "螺旋舞（截取）",
  "Mini1_B_StretchDance": "伸展舞",
  "Mini1_B_WiggleDance": "摇摆舞",
  "one leg with palms_005_Skeleton0": "单腿撑掌",
  "right_boxing_modified_v3": "右拳击",
  "single-leg squat1_Skeleton0": "单腿深蹲",
  "stand_home_10s": "原地站立",
};

const slug = (name) => name.replace(/ /g, "-").replace(/_/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").toLowerCase();

// ---------------------------------------------------------------- npy / npz 读取
function parseNpy(buffer) {
  const major = buffer[6];
  const headerLength = major === 1 ? buffer.readUInt16LE(8) : buffer.readUInt32LE(8);
  const headerStart = major === 1 ? 10 : 12;
  const header = buffer.subarray(headerStart, headerStart + headerLength).toString("latin1");
  const descr = /'descr':\s*'([^']+)'/.exec(header)[1];
  const shape = /'shape':\s*\(([^)]*)\)/.exec(header)[1].split(",").map((part) => part.trim()).filter(Boolean).map(Number);
  const dataStart = headerStart + headerLength;
  const count = shape.reduce((total, dimension) => total * dimension, 1);
  if (descr.startsWith("<U")) {
    const width = Number(descr.slice(2));
    const raw = buffer.subarray(dataStart, dataStart + count * width * 4);
    const strings = [];
    for (let i = 0; i < count; i += 1) {
      let text = "";
      for (let c = 0; c < width; c += 1) {
        const code = raw.readUInt32LE((i * width + c) * 4);
        if (code) text += String.fromCodePoint(code);
      }
      strings.push(text);
    }
    return { descr, shape, strings, data: strings };
  }
  const bytesPer = { "<f4": 4, "<f8": 8, "|i1": 1, "|u1": 1, "<i4": 4, "<i8": 8 }[descr];
  if (!bytesPer) throw new Error(`不支持的 dtype ${descr}`);
  // byteOffset 不一定是 4 的倍数，先拷贝再取 buffer，避免 Float32Array 抛 RangeError。
  const aligned = new Uint8Array(buffer.subarray(dataStart, dataStart + count * bytesPer));
  const data = descr === "<f4" ? new Float32Array(aligned.buffer, 0, count)
    : descr === "<f8" ? new Float64Array(aligned.buffer, 0, count)
      : descr === "|i1" ? new Int8Array(aligned.buffer, 0, count)
        : descr === "|u1" ? aligned
          : descr === "<i4" ? new Int32Array(aligned.buffer, 0, count)
            : new BigInt64Array(aligned.buffer, 0, count);
  return { descr, shape, data };
}

function readNpz(file) {
  const buffer = readFileSync(file);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 66000); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error(`${file} 不是 zip`);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const arrays = {};
  for (let i = 0; i < entryCount; i += 1) {
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    arrays[name.replace(/\.npy$/, "")] = parseNpy(method === 0 ? compressed : inflateRawSync(compressed));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return arrays;
}

// ---------------------------------------------------------------- npz → 46 列
const quatToMat = ([w, x, y, z]) => [
  [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
  [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
  [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
];
const transpose = (m) => [[m[0][0], m[1][0], m[2][0]], [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]]];
const multiply = (m, v) => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];

/** 按约定从 npz 推导 goal 帧；同时核对关节名与策略序一致。 */
function framesFromNpz(npz) {
  const frames = npz.joint_pos.shape[0];
  const joints = npz.joint_pos.shape[1];
  const bodies = npz.body_pos_w.shape[1];
  const jointNames = npz.joint_names.strings;
  if (joints !== 18 || !jointNames.every((name, index) => name === M1_TRACK_POLICY_JOINT_NAMES[index])) {
    throw new Error("npz 的 joint_names 与策略序不一致");
  }
  const root = npz.body_names.strings.indexOf("base_link");
  if (root === -1) throw new Error("npz 缺少 base_link");
  const goal = new Float32Array(frames * M1_TRACK_GOAL_FRAME);
  for (let t = 0; t < frames; t += 1) {
    const quaternion = [0, 1, 2, 3].map((k) => Number(npz.body_quat_w.data[(t * bodies + root) * 4 + k]));
    const rotation = quatToMat(quaternion);
    const inverse = transpose(rotation);
    for (let j = 0; j < joints; j += 1) {
      goal[t * M1_TRACK_GOAL_FRAME + j] = Number(npz.joint_pos.data[t * joints + j]) - M1_TRACK_DEFAULT_POSE[j];
      goal[t * M1_TRACK_GOAL_FRAME + 18 + j] = Number(npz.joint_vel.data[t * joints + j]);
    }
    const gravity = multiply(inverse, [0, 0, -1]);
    const angular = multiply(inverse, [0, 1, 2].map((k) => Number(npz.body_ang_vel_w.data[(t * bodies + root) * 3 + k])));
    const world = [0, 1, 2].map((k) => Number(npz.body_lin_vel_w.data[(t * bodies + root) * 3 + k]));
    // 偏航系：只按机体偏航把水平速度旋回去，z 保持世界系（整机体系旋转会让偏差涨到 2.6e-2）。
    const yaw = Math.atan2(rotation[1][0], rotation[0][0]);
    const linear = [Math.cos(yaw) * world[0] + Math.sin(yaw) * world[1], -Math.sin(yaw) * world[0] + Math.cos(yaw) * world[1], world[2]];
    for (let k = 0; k < 3; k += 1) {
      goal[t * M1_TRACK_GOAL_FRAME + 36 + k] = gravity[k];
      goal[t * M1_TRACK_GOAL_FRAME + 39 + k] = angular[k];
      goal[t * M1_TRACK_GOAL_FRAME + 42 + k] = linear[k];
    }
    goal[t * M1_TRACK_GOAL_FRAME + 45] = Number(npz.body_pos_w.data[(t * bodies + root) * 3 + 2]);
  }
  return { frames, goal };
}

function framesFromNpy(npy) {
  const frames = npy.shape[0];
  if (npy.shape[1] !== M1_TRACK_GOAL_FRAME) throw new Error(`npy 列数 ${npy.shape[1]} ≠ ${M1_TRACK_GOAL_FRAME}`);
  if (!(npy.data instanceof Float32Array)) throw new Error(`npy dtype ${npy.descr} 不是 float32`);
  return { frames, goal: npy.data };
}

const maxDifference = (a, b) => {
  if (a.frames !== b.frames) return Infinity;
  let worst = 0;
  for (let i = 0; i < a.goal.length; i += 1) worst = Math.max(worst, Math.abs(a.goal[i] - b.goal[i]));
  return worst;
};

// ---------------------------------------------------------------- 打包
mkdirSync(OUT_DIR, { recursive: true });
const refNames = DANCE_ONLY ? [] : readdirSync(REF_DIR).filter((name) => name.endsWith(".npy")).map((name) => name.slice(0, -4));
const danceNames = readdirSync(DANCE_DIR).filter((name) => name.endsWith(".npz")).map((name) => name.slice(0, -4));
const verifyRows = [];
const rows = [];

function pack(name, frames, source) {
  const payload = {
    version: 2,
    robot: "m1Edu",
    fps: M1_TRACK_FPS,
    frames: frames.frames,
    title: TITLES[name] || name,
    source,
    jointNames: M1_TRACK_POLICY_JOINT_NAMES,
    goalFrame: M1_TRACK_GOAL_FRAME,
    // 5 位小数足够（关节角 1e-5 rad、速度 1e-5 rad/s），文本体积比全精度小三分之一。
    goal: Array.from(frames.goal, (value) => Number(value.toFixed(5))),
  };
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  const compressed = gzipSync(raw, { level: 9 });
  const file = join(OUT_DIR, `${slug(name)}.json.gz`);
  writeFileSync(file, compressed);
  let minHeight = Infinity, maxHeight = -Infinity, maxTilt = 0;
  for (let t = 0; t < frames.frames; t += 1) {
    const height = frames.goal[t * M1_TRACK_GOAL_FRAME + 45];
    minHeight = Math.min(minHeight, height);
    maxHeight = Math.max(maxHeight, height);
    maxTilt = Math.max(maxTilt, Math.acos(Math.max(-1, Math.min(1, -frames.goal[t * M1_TRACK_GOAL_FRAME + 38]))) * 180 / Math.PI);
  }
  rows.push({
    name, file: file.split(/[\\/]/).pop(), frames: frames.frames, seconds: frames.frames / M1_TRACK_FPS,
    kb: compressed.length / 1024, minHeight, maxHeight, maxTilt, source,
  });
}

for (const name of refNames) {
  const frames = framesFromNpy(parseNpy(readFileSync(join(REF_DIR, `${name}.npy`))));
  pack(name, frames, `reference_xiufu/${name}.npy`);
  if (VERIFY && danceNames.includes(name)) {
    const derived = framesFromNpz(readNpz(join(DANCE_DIR, `${name}.npz`)));
    verifyRows.push({ name, difference: maxDifference(frames, derived) });
  }
}
for (const name of danceNames) {
  if (refNames.includes(name)) continue;
  pack(name, framesFromNpz(readNpz(join(DANCE_DIR, `${name}.npz`))), `dance (copy)/${name}.npz（按约定推导）`);
}

const pad = (text, width) => String(text).padEnd(width);
console.log(`${pad("片段", 34)}${pad("帧", 6)}${pad("秒", 8)}${pad("KB", 8)}${pad("根高度", 16)}${pad("最大倾角", 10)}来源`);
for (const row of rows) {
  console.log(`${pad(row.name, 34)}${pad(row.frames, 6)}${pad(row.seconds.toFixed(2), 8)}${pad(row.kb.toFixed(0), 8)}${pad(`${row.minHeight.toFixed(3)}~${row.maxHeight.toFixed(3)}`, 16)}${pad(`${row.maxTilt.toFixed(1)}°`, 10)}${row.source}`);
}
const total = rows.reduce((sum, row) => sum + row.kb, 0);
console.log(`\n合计 ${rows.length} 段，${total.toFixed(0)} KB，输出目录 ${OUT_DIR}`);

if (VERIFY) {
  console.log("\n--verify：npz 推导帧 vs 同名 npy 的最大绝对差");
  for (const row of verifyRows) {
    const verdict = row.difference < 1e-5 ? "一致" : "不一致（采用 npy）";
    console.log(`  ${pad(row.name, 34)}${Number.isFinite(row.difference) ? row.difference.toExponential(2) : "帧数不同"}  ${verdict}`);
  }
}
