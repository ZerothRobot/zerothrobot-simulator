// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验索引化网格包（meshes.bin，OMSH v2）与原始 STL 的几何一致性：索引逐位无损、
 *    顶点 int16 量化误差在一个量化步长内，并校验物理 MJCF 的视觉网格剥离。
 *    网格包由 npm run assets:compress（scripts/pack-meshes.mjs）生成。
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { parseMeshPack } from "../src/simulator/mesh-pack.js";
import { stripVisualMeshes } from "../src/simulator/physics-xml.js";
import { readStl } from "../scripts/mesh-pack-core.mjs";

const ROBOTS = [
  { key: "bridge", mjcf: "bridge.xml" },
  { key: "origo", mjcf: "origo.xml" },
  { key: "m1_edu", mjcf: "m1_edu.xml" },
];

const robotDirectory = (key) => new URL(`../public/robot/${key}/`, import.meta.url);

function meshDeclarations(xml) {
  return [...xml.matchAll(/<mesh\b[^>]*\bfile="([^"]+)"[^>]*\/?>/g)].map((match) => ({
    name: match[0].match(/\bname="([^"]+)"/)?.[1] ?? match[1].replace(/\.[^.]+$/, ""),
    file: match[1],
  }));
}

async function loadPack(key) {
  const path = new URL("meshes.bin", robotDirectory(key));
  assert.ok(
    existsSync(path),
    `缺少 ${key}/meshes.bin；先运行 npm run assets:compress（或 node scripts/pack-meshes.mjs）`,
  );
  return parseMeshPack(new Uint8Array(readFileSync(path)));
}

/** 顶点表逐轴最大跨度，用于推导 int16 量化步长（误差上界 = span/65535）。 */
function maxSpan(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length / 3; i += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[i * 3 + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  return Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
}

for (const { key, mjcf } of ROBOTS) {
  test(`${key}：网格包覆盖 MJCF 声明的全部网格`, async () => {
    const xml = readFileSync(new URL(mjcf, robotDirectory(key)), "utf8");
    const declared = meshDeclarations(xml);
    const pack = await loadPack(key);
    assert.equal(pack.size, declared.length, "网格数量应与 MJCF 声明一致");
    for (const { name } of declared) assert.ok(pack.has(name), `网格包缺少 ${name}`);
  });

  test(`${key}：网格包索引逐位无损、顶点量化误差在步长内`, async () => {
    const xml = readFileSync(new URL(mjcf, robotDirectory(key)), "utf8");
    const pack = await loadPack(key);
    let triangles = 0;
    for (const { name, file } of meshDeclarations(xml)) {
      const stl = readStl(new Uint8Array(readFileSync(new URL(file, robotDirectory(key)))));
      const mesh = pack.get(name);
      assert.equal(mesh.triangles, stl.count, `${name} 三角形数不符`);
      const bound = maxSpan(stl.positions) / 65535 + 1e-9;
      // 索引只是换了一种存放方式，必须逐位无损；顶点经 int16 量化，误差限于一个量化步长。
      for (let corner = 0; corner < stl.count * 3; corner += 1) {
        const index = mesh.indices[corner];
        for (let axis = 0; axis < 3; axis += 1) {
          const error = Math.abs(mesh.positions[index * 3 + axis] - stl.positions[corner * 3 + axis]);
          assert.ok(error <= bound, `${name} 第 ${corner} 个角点第 ${axis} 分量误差 ${error} 超出量化步长 ${bound}`);
        }
      }
      assert.equal(mesh.positions.length % 3, 0, "顶点表应为 3 的倍数");
      const vertexCount = mesh.positions.length / 3;
      for (let index = 0; index < mesh.indices.length; index += 1) {
        assert.ok(mesh.indices[index] < vertexCount, `${name} 索引越界`);
      }
      triangles += mesh.triangles;
    }
    assert.ok(triangles > 0);
  });
}

test("网格包既可从 Uint8Array 也可从 ArrayBuffer 解析", async () => {
  // fetchBinary 返回 ArrayBuffer，而测试里常用 Uint8Array；两种入参都必须支持。
  const buffer = readFileSync(new URL("meshes.bin", robotDirectory("origo")));
  const exact = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const fromBuffer = await parseMeshPack(exact);
  const fromBytes = await parseMeshPack(new Uint8Array(exact));
  assert.equal(fromBuffer.size, fromBytes.size);
  assert.deepEqual([...fromBuffer.keys()], [...fromBytes.keys()]);
  const [name, mesh] = [...fromBuffer.entries()][0];
  assert.deepEqual(Array.from(mesh.indices.slice(0, 12)), Array.from(fromBytes.get(name).indices.slice(0, 12)));
});

for (const { key, mjcf } of ROBOTS) {
  test(`${key}：物理 MJCF 剥离纯视觉网格且幂等`, () => {
    const xml = readFileSync(new URL(mjcf, robotDirectory(key)), "utf8");
    const stripped = stripVisualMeshes(xml);

    // 剥离后不应再有任何可剥离的视觉 mesh geom，说明判据稳定。
    const again = stripVisualMeshes(stripped.xml);
    assert.equal(again.removedGeoms, 0, "剥离结果应当幂等");
    assert.equal(again.removedMeshAssets.length, 0);

    // 仍被引用的网格必须都是非视觉的（物理需要）。
    const remaining = [...stripped.xml.matchAll(/<geom\b[^>]*mesh="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(remaining.sort(), [...stripped.physicsMeshFiles].sort().map((file) => {
      const declaration = meshDeclarations(xml).find((item) => item.file === file);
      return declaration ? declaration.name : file;
    }).sort());

    // 物理网格文件必须真实存在，否则 MuJoCo 无法编译。
    for (const file of stripped.physicsMeshFiles) {
      assert.ok(existsSync(new URL(file, robotDirectory(key))), `物理网格缺失：${key}/${file}`);
    }
  });
}

test("物理剥离移除的网格数量符合各机器人资产结构", () => {
  const expectations = {
    bridge: { geoms: 24, files: ["left_ankle_roll_link.STL", "right_ankle_roll_link.STL"] },
    origo: { geoms: 22, files: [] },
    m1_edu: { geoms: 22, files: ["imu_Link.STL"] },
  };
  for (const { key, mjcf } of ROBOTS) {
    const stripped = stripVisualMeshes(readFileSync(new URL(mjcf, robotDirectory(key)), "utf8"));
    assert.equal(stripped.removedGeoms, expectations[key].geoms, `${key} 移除的视觉 geom 数不符`);
    assert.deepEqual([...stripped.physicsMeshFiles].sort(), expectations[key].files, `${key} 物理网格清单不符`);
  }
});

test("物理剥离能解析 class 继承的 contype/conaffinity", () => {
  const xml = [
    "<mujoco>",
    '  <default><default class="robot"><default class="visual">',
    '    <geom contype="0" conaffinity="0" group="2" />',
    "  </default></default></default>",
    "  <asset>",
    '    <mesh name="a" file="a.stl" />',
    '    <mesh name="b" file="b.stl" />',
    "  </asset>",
    '  <worldbody><body name="x"><inertial mass="1" diaginertia="1 1 1" />',
    '    <geom type="mesh" mesh="a" class="visual" />',
    '    <geom type="mesh" mesh="b" class="solid" />',
    "  </body></worldbody>",
    "</mujoco>",
  ].join("\n");
  const stripped = stripVisualMeshes(xml);
  assert.equal(stripped.removedGeoms, 1, "只应移除继承视觉默认值的 geom");
  assert.deepEqual(stripped.physicsMeshFiles, ["b.stl"]);
  assert.match(stripped.xml, /mesh="b"/);
  assert.doesNotMatch(stripped.xml, /mesh="a"/);
  assert.doesNotMatch(stripped.xml, /file="a\.stl"/);
});
