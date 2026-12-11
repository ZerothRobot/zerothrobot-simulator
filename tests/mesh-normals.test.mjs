// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验折痕法线（src/simulator/mesh-normals.js）：几何必须与源网格逐三角形一致
 *    （位置重排后索引仍指向原来的角点），硬边保留、共享顶点不拆分、曲面被平滑。
 */

import assert from "node:assert/strict";
import test from "node:test";

import * as THREE from "three";

import { withCreasedNormals } from "../src/simulator/mesh-normals.js";
import { creasedNormals } from "../src/simulator/mesh-normals-core.js";

function geometryFrom(positions, indices) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
  return geometry;
}

/** 8 个共享顶点、12 个三角形的立方体：所有棱都是 90°，应当全部保留硬边。 */
function weldedCube() {
  const positions = [];
  for (const z of [0, 1]) for (const y of [0, 1]) for (const x of [0, 1]) positions.push(x, y, z);
  const index = (x, y, z) => x + y * 2 + z * 4;
  const quads = [
    [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1]], // -x
    [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]], // +x
    [[0, 0, 0], [0, 0, 1], [1, 0, 1], [1, 0, 0]], // -y
    [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]], // +y
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], // -z
    [[0, 0, 1], [0, 1, 1], [1, 1, 1], [1, 0, 1]], // +z
  ];
  const indices = [];
  for (const quad of quads) {
    const [a, b, c, d] = quad.map(([x, y, z]) => index(x, y, z));
    indices.push(a, b, c, a, c, d);
  }
  return { positions, indices };
}

/** 读第 i 个顶点的法线：normal 以归一化 Int16 存储，getX/getY/getZ 会自动反量化。 */
function normalAt(geometry, index) {
  const attribute = geometry.getAttribute("normal");
  return [attribute.getX(index), attribute.getY(index), attribute.getZ(index)];
}

test("硬边立方体：几何不变、每个面一条轴向法线、顶点按面拆分", () => {
  const { positions, indices } = weldedCube();
  const source = geometryFrom(positions, indices);
  const out = withCreasedNormals(source);
  const outPositions = out.getAttribute("position").array;
  const outIndices = out.getIndex().array;

  assert.equal(outIndices.length, indices.length);
  // 12 个三角形 × 3 个角点都是硬边 → 24 个顶点（8 个共享顶点各拆成 3 个）。
  assert.equal(out.getAttribute("normal").count, 24);

  for (let i = 0; i < indices.length; i += 1) {
    const source = indices[i] * 3;
    const target = outIndices[i] * 3;
    // 位置必须仍是"原来那个角点"的坐标。
    assert.equal(outPositions[target], positions[source]);
    assert.equal(outPositions[target + 1], positions[source + 1]);
    assert.equal(outPositions[target + 2], positions[source + 2]);
    // 90° 硬边：法线就是面法线，落在坐标轴上。
    const axis = normalAt(out, outIndices[i]);
    assert.equal(axis.filter((value) => Math.abs(Math.abs(value) - 1) < 1e-4).length, 1);
  }
  assert.ok(out.boundingBox && out.boundingSphere);
});

test("平面网格：共享顶点不拆分，法线一致朝上", () => {
  const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
  const indices = [0, 1, 2, 0, 2, 3];
  const out = withCreasedNormals(geometryFrom(positions, indices));
  assert.equal(out.getAttribute("normal").count, 4);
  for (let i = 0; i < out.getAttribute("normal").count; i += 1) {
    const [x, y, z] = normalAt(out, i);
    assert.ok(Math.abs(x) < 1e-4 && Math.abs(y) < 1e-4);
    assert.ok(Math.abs(z - 1) < 1e-4);
  }
});

test("圆柱侧面：相邻面被平滑，共享顶点得到同一条法线", () => {
  const segments = 16;
  const positions = [];
  for (let i = 0; i < segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2;
    positions.push(Math.cos(angle), Math.sin(angle), 0, Math.cos(angle), Math.sin(angle), 1);
  }
  const indices = [];
  for (let i = 0; i < segments; i += 1) {
    const a = i * 2, b = ((i + 1) % segments) * 2;
    indices.push(a, b, b + 1, a, b + 1, a + 1);
  }
  const out = withCreasedNormals(geometryFrom(positions, indices), THREE.MathUtils.degToRad(40));
  const outIndices = out.getIndex().array;
  // 相邻面夹角 22.5° < 40°：顶点不拆分。
  assert.equal(out.getAttribute("normal").count, segments * 2);
  // 同一顶点在不同三角形里的法线编号相同，且法线被平滑到更接近径向（不再是纯面法线）。
  assert.equal(outIndices[0], outIndices[3]);
  const normal = normalAt(out, outIndices[0]);
  assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-4);
  assert.ok(Math.abs(normal[2]) < 1e-4);
  // 顶点 0 在 (1,0,0)：面法线偏 11.25°，平滑后应当更贴近径向。
  const faceNormal = [Math.cos(Math.PI / 16), Math.sin(Math.PI / 16), 0];
  assert.ok(normal[0] > faceNormal[0]);
  assert.ok(Math.abs(normal[1]) < faceNormal[1]);
});

test("非索引几何：没有共享顶点可平滑，原样返回", () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  assert.equal(withCreasedNormals(geometry), geometry);
});

test("核心模块与 three 包装层逐数组一致（worker 与主线程回退走同一条路径）", () => {
  const { positions, indices } = weldedCube();
  const baked = creasedNormals(new Float32Array(positions), new Uint32Array(indices));
  const out = withCreasedNormals(geometryFrom(positions, indices));
  assert.ok(baked);
  assert.deepEqual(Array.from(baked.positions), Array.from(out.getAttribute("position").array));
  assert.deepEqual(Array.from(baked.normals), Array.from(out.getAttribute("normal").array));
  assert.deepEqual(Array.from(baked.index), Array.from(out.getIndex().array));
  assert.equal(baked.vertexCount, out.getAttribute("normal").count);
});

test("核心模块：缺少索引或位置时返回 null，调用方原样返回源几何", () => {
  assert.equal(creasedNormals(new Float32Array(9), null), null);
  assert.equal(creasedNormals(null, new Uint32Array([0, 1, 2])), null);
  assert.equal(creasedNormals(new Float32Array(9), new Uint32Array(0)), null);
});

test("大网格：法线/顶点缓冲区扩容后几何仍然一致", () => {
  // 之字形长条：相邻四边形在折线处都是硬边，新顶点数约为原顶点的两倍，
  // 会同时触发法线与来源索引两个缓冲区的扩容（真实机器人网格走的就是这条路径）。
  const segments = 600;
  const positions = [];
  for (let i = 0; i <= segments; i += 1) {
    const z = i % 2;
    positions.push(i, 0, z, i, 1, z);
  }
  const indices = [];
  for (let i = 0; i < segments; i += 1) {
    const a = i * 2, b = a + 2;
    indices.push(a, b, b + 1, a, b + 1, a + 1);
  }
  const out = withCreasedNormals(geometryFrom(positions, indices));
  const outPositions = out.getAttribute("position").array;
  const outIndices = out.getIndex().array;
  assert.ok(out.getAttribute("normal").count > positions.length / 3, "应当发生顶点拆分与扩容");
  for (let i = 0; i < indices.length; i += 1) {
    const source = indices[i] * 3;
    const target = outIndices[i] * 3;
    assert.equal(outPositions[target], positions[source]);
    assert.equal(outPositions[target + 1], positions[source + 1]);
    assert.equal(outPositions[target + 2], positions[source + 2]);
  }
  for (let i = 0; i < out.getAttribute("normal").count; i += 1) {
    const [x, y, z] = normalAt(out, i);
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-4);
  }
});
