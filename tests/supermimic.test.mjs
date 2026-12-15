// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验 SuperMimic 重定向轨迹样例、观测和未来目标特征。
 *    测试特征顺序、帧末保持策略及样例资源契约。
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import test from "node:test";

import { fetchBinary } from "../src/shared/binary.js";
import {
  buildSuperMimicGoal,
  buildSuperMimicObservation,
  parseMotionCatalog,
} from "../src/simulator/supermimic.js";

function sampleClip(frames = 2) {
  const data = new Float32Array(frames * 55);
  for (let frame = 0; frame < frames; frame += 1) {
    const offset = frame * 55;
    data[offset] = frame;
    data[offset + 3] = 1;
    data[offset + 7] = 2;
    data[offset + 10] = 3;
    for (let joint = 0; joint < 21; joint += 1) {
      data[offset + 13 + joint] = joint + frame;
      data[offset + 34 + joint] = 2;
    }
  }
  return { frames, data };
}

test("SuperMimic 单帧观测按训练维度和特征顺序构造", () => {
  const observation = buildSuperMimicObservation({
    jointPosition: Array.from({ length: 21 }, (_, index) => index + 1),
    jointVelocity: Array.from({ length: 21 }, () => 2),
    defaultPose: Array.from({ length: 21 }, () => 1),
    rootQuaternion: [1, 0, 0, 0],
    rootAngularVelocity: [3, 4, 5],
    previousAction: Array.from({ length: 21 }, () => 0.5),
    referenceQuaternion: [1, 0, 0, 0],
  });
  assert.equal(observation.length, 75);
  assert.deepEqual(Array.from(observation.slice(0, 3)), [0, 1, 2]);
  assert.deepEqual(Array.from(observation.slice(21, 24)), [2, 2, 2]);
  assert.deepEqual(Array.from(observation.slice(42, 48)), [3, 4, 5, 0, 0, -1]);
  assert.deepEqual(Array.from(observation.slice(69)), [1, 0, 0, 1, 0, 0]);
});

test("SuperMimic 未来目标包含根位姿、速度和关节轨迹", () => {
  const goal = buildSuperMimicGoal(sampleClip(), 0, 2);
  assert.equal(goal.length, 114);
  assert.deepEqual(Array.from(goal.slice(0, 15)), [
    1, 0, 0,
    1, 0, 0, 1, 0, 0,
    2, 0, 0,
    3, 0, 0,
  ]);
  assert.equal(goal[15], 1);
  assert.ok(Math.abs(goal[36] - 0.2) < 1e-6);
  assert.deepEqual(Array.from(goal.slice(57, 72)), [
    1, 0, 0,
    1, 0, 0, 1, 0, 0,
    0, 0, 0,
    0, 0, 0,
  ]);
  assert.equal(goal[93], 0);
});

test("SuperMimic 旋转特征使用世界坐标到参考根部局部坐标的方向", () => {
  const half = Math.SQRT1_2;
  const clip = sampleClip();
  clip.data[3] = half;
  clip.data[6] = half;
  clip.data[55 + 3] = half;
  clip.data[55 + 6] = half;
  clip.data[55 + 7] = 1;
  clip.data[55 + 34] = 2;
  const goal = buildSuperMimicGoal(clip, 0, 1);
  assert.ok(Math.abs(goal[9]) < 1e-6);
  assert.ok(Math.abs(goal[10] + 1) < 1e-6);
  assert.ok(Math.abs(goal[11]) < 1e-6);
  const observation = buildSuperMimicObservation({
    jointPosition: Array(21).fill(0),
    jointVelocity: Array(21).fill(0),
    defaultPose: Array(21).fill(0),
    rootQuaternion: [half, 0, 0, half],
    rootAngularVelocity: [1, 0, 0],
    previousAction: Array(21).fill(0),
    referenceQuaternion: [half, 0, 0, half],
  });
  assert.ok(Math.abs(observation[42]) < 1e-6);
  assert.ok(Math.abs(observation[43] + 1) < 1e-6);
  assert.deepEqual(Array.from(observation.slice(69)), [1, 0, 0, 1, 0, 0]);
});

test("打包的 Origo SuperMimic 轨迹资产包含四类全身样例", () => {
  const compressed = readFileSync(new URL("../public/motions/origo/tracking/origo-supermimic-samples.json.gz", import.meta.url));
  const catalog = parseMotionCatalog(gunzipSync(compressed).toString("utf8"));
  assert.deepEqual(catalog.clips.map((clip) => clip.id), [
    "walk1_subject1", "dance2_subject3", "jumps1_subject5", "fallAndGetUp3_subject1",
  ]);
  for (const clip of catalog.clips) {
    assert.equal(clip.frames, 601);
    assert.equal(clip.data.length, clip.frames * 55);
    assert.ok(clip.data.every(Number.isFinite));
    assert.equal(buildSuperMimicGoal(clip, 0, 10).length, 570);
  }
});

test("直接读取 gzip 轨迹资产时返回解压后的 JSON", async () => {
  const compressed = readFileSync(new URL("../public/motions/origo/tracking/origo-supermimic-samples.json.gz", import.meta.url));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(compressed, { status: 200 });
  try {
    const bytes = await fetchBinary("/motions/origo/tracking/origo-supermimic-samples.json.gz");
    assert.match(new TextDecoder().decode(bytes), /^\{"version":1,"robot":"origo"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("gzip 内容异常时不回退到 Space 未发布的原始文件", async () => {
  const requested = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    if (String(url).endsWith(".gz")) {
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "application/gzip" },
      });
    }
    return new Response(new Uint8Array([8, 8]), { status: 200 });
  };
  try {
    await assert.rejects(fetchBinary("/policies/test/corrupt-int8.onnx"));
    assert.ok(requested.every((url) => url.endsWith(".gz")), "不应继续请求原始 .onnx");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
