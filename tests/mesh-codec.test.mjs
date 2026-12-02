// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验 OMSH v2 网格包的 meshopt int16 编码往返：顶点量化精度在界内、索引逐位无损、
 *    三角形数不变，且编码后体积小于 float32 基线。用合成网格驱动 pack/parse 纯函数，
 *    不依赖构建产物，可在 npm test 中快速运行。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { packMeshes } from "../scripts/mesh-pack-core.mjs";
import { MESH_PACK_MAGIC, MESH_PACK_VERSION, parseMeshPack } from "../src/simulator/mesh-pack.js";

/** 生成 N×N 平滑网格：顶点共享、坐标连续，便于 meshopt 压缩。 */
function gridMesh(name, n, IndexArray) {
  const vertices = new Float32Array(n * n * 3);
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      const i = (y * n + x) * 3;
      vertices[i] = x / (n - 1) - 0.5;
      vertices[i + 1] = y / (n - 1) - 0.5;
      vertices[i + 2] = 0.1 * Math.sin(x * 0.3) * Math.cos(y * 0.3);
    }
  }
  const indices = new IndexArray((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let y = 0; y < n - 1; y += 1) {
    for (let x = 0; x < n - 1; x += 1) {
      const a = y * n + x, b = a + 1, c = a + n, d = c + 1;
      indices[k++] = a; indices[k++] = c; indices[k++] = b;
      indices[k++] = b; indices[k++] = c; indices[k++] = d;
    }
  }
  return { name, vertices, indices };
}

function maxSpan(vertices) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length / 3; i += 1) {
    for (let k = 0; k < 3; k += 1) {
      const v = vertices[i * 3 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
}

test("网格包格式为 OMSH v2", () => {
  assert.equal(MESH_PACK_MAGIC, "OMSH");
  assert.equal(MESH_PACK_VERSION, 2, "meshopt int16 编码需要 v2 格式");
});

test("合成网格 pack/parse 往返：索引逐位无损、三角形数不变", async () => {
  const meshes = [gridMesh("small_u16", 32, Uint16Array), gridMesh("large_u32", 48, Uint32Array)];
  const packed = await packMeshes(meshes);
  const parsed = await parseMeshPack(packed);
  assert.equal(parsed.size, meshes.length);
  for (const source of meshes) {
    const mesh = parsed.get(source.name);
    assert.ok(mesh, `缺少网格 ${source.name}`);
    assert.equal(mesh.triangles, source.indices.length / 3);
    assert.deepEqual(Array.from(mesh.indices), Array.from(source.indices), `${source.name} 索引必须逐位无损`);
    assert.equal(mesh.positions.length, source.vertices.length);
  }
});

test("顶点量化误差在一个量化步长内", async () => {
  const meshes = [gridMesh("g", 40, Uint32Array)];
  const parsed = await parseMeshPack(await packMeshes(meshes));
  const source = meshes[0];
  const mesh = parsed.get(source.name);
  const bound = maxSpan(source.vertices) / 65535 + 1e-9;
  let worst = 0;
  for (let i = 0; i < source.vertices.length; i += 1) {
    const e = Math.abs(mesh.positions[i] - source.vertices[i]);
    if (e > worst) worst = e;
    assert.ok(e <= bound, `顶点分量 ${i} 误差 ${e} 超出量化步长 ${bound}`);
  }
  assert.ok(worst > 0, "int16 量化应引入非零的微小误差（区别于无损 float32）");
});

test("编码后体积小于 float32 基线", async () => {
  const meshes = [gridMesh("g", 48, Uint32Array)];
  const packed = await packMeshes(meshes);
  const baseline = meshes[0].vertices.byteLength + meshes[0].indices.byteLength;
  assert.ok(packed.length < baseline, `编码包 ${packed.length} 应小于 float32 基线 ${baseline}`);
});

test("parseMeshPack 接受 Uint8Array 与 ArrayBuffer", async () => {
  const packed = await packMeshes([gridMesh("g", 24, Uint16Array)]);
  const exact = packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength);
  const fromBytes = await parseMeshPack(packed);
  const fromBuffer = await parseMeshPack(exact);
  assert.deepEqual([...fromBytes.keys()], [...fromBuffer.keys()]);
  const [name] = [...fromBytes.keys()];
  assert.deepEqual(Array.from(fromBytes.get(name).indices), Array.from(fromBuffer.get(name).indices));
});

test("拒绝错误标识与不支持的版本", async () => {
  const packed = await packMeshes([gridMesh("g", 8, Uint16Array)]);
  const bad = Uint8Array.from(packed);
  bad[0] = 0x58; // 破坏 magic
  await assert.rejects(() => parseMeshPack(bad), /标识不符/);
  const badVersion = Uint8Array.from(packed);
  new DataView(badVersion.buffer).setUint16(4, 99, true);
  await assert.rejects(() => parseMeshPack(badVersion), /版本/);
});