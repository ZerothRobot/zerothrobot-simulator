// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验碰撞网格内联化（src/simulator/physics-inline.js）的几何契约：
 *    顶点按首次出现顺序去重、数字读回 float32 逐位相同、<mesh> 改写后不再引用文件。
 *    内联化替代 MjVFS.addBuffer（逐字节过 embind），物理必须逐位不变。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { dedupeVertices, inlinePhysicsMeshes, meshInlineAttributes, parseBinaryStl } from "../src/simulator/physics-inline.js";

// 一件最小二进制 STL：两个共用一条边的三角形（顶点 0/1/2/3，其中 2 与 3 位置不同）。
function buildStl(triangles) {
  const bytes = new Uint8Array(84 + triangles.length * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((corners, index) => {
    const base = 84 + index * 50;
    corners.forEach((corner, k) => {
      const at = base + 12 + k * 12;
      view.setFloat32(at, corner[0], true);
      view.setFloat32(at + 4, corner[1], true);
      view.setFloat32(at + 8, corner[2], true);
    });
  });
  return bytes;
}

const TRIANGLES = [
  [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
  [[1, 0, 0], [1, 1, 0], [0, 1, 0]],
];

test("解析与去重：顶点按首次出现顺序去重，面索引指向去重后的顶点表", () => {
  const { positions, triangles } = parseBinaryStl(buildStl(TRIANGLES));
  assert.equal(triangles, 2);
  assert.equal(positions.length, 18);
  const { unique, faces, uniqueCount } = dedupeVertices(positions, triangles);
  assert.equal(uniqueCount, 4, "两个三角形共 6 个顶点，其中 2 个重复 → 4 个唯一顶点");
  assert.deepEqual([...faces], [0, 1, 2, 1, 3, 2]);
  assert.deepEqual([...unique.slice(0, 3)], [0, 0, 0]);
  assert.deepEqual([...unique.slice(3, 6)], [1, 0, 0]);
  assert.deepEqual([...unique.slice(9, 12)], [1, 1, 0]);
});

test("数字输出：9 位有效数字读回 float32 逐位相同（含极小值与负零）", () => {
  const samples = [0.1, 0.5, -0.25, 1e-7, 123.45678, -0.000123456, 3.4028235e38, 1.1754944e-38];
  for (const value of samples) {
    const exact = Math.fround(value);
    const text = meshInlineAttributes(buildStl([[[exact, exact, exact], [exact, exact, exact], [exact, exact, exact]]])).vertex;
    for (const token of text.split(" ")) {
      assert.equal(Math.fround(Number(token)), exact, `${token} 读回后与 ${exact} 不一致`);
    }
  }
});

test("改写 MJCF：带 file 的 <mesh> 换成内联顶点 / 面，file 与 content_type 一并去掉", () => {
  const xml = `<mujoco><asset><mesh name="a" content_type="model/stl" file="a.STL" /><mesh name="b" file="b.STL" /></asset></mujoco>`;
  const meshes = [
    { file: "a.STL", bytes: buildStl(TRIANGLES) },
    { file: "b.STL", bytes: buildStl(TRIANGLES) },
  ];
  const { xml: rewritten, inlined } = inlinePhysicsMeshes(xml, meshes);
  assert.equal(inlined, 2);
  assert.ok(!rewritten.includes('file="'), "改写后不应再引用文件");
  assert.ok(!rewritten.includes("content_type"), "content_type 只对文件有意义");
  assert.equal((rewritten.match(/vertex="/g) || []).length, 2);
  assert.equal((rewritten.match(/face="/g) || []).length, 2);
  assert.ok(rewritten.includes('name="a"'), "name 必须保留：geom 靠它引用网格");
});

test("改写 MJCF：没给字节的引用保持原样（交给 MuJoCo 报错，不在这里吞掉）", () => {
  const xml = `<mujoco><asset><mesh name="a" file="a.STL" /></asset></mujoco>`;
  const { xml: rewritten, inlined } = inlinePhysicsMeshes(xml, []);
  assert.equal(inlined, 0);
  assert.equal(rewritten, xml);
});
