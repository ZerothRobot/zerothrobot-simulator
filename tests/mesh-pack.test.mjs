// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验索引化网格包（meshes.bin，OMSH v2）与原始 STL 的几何契约：打包顶点全部取自
 *    原 STL（int16 量化误差在一个步长内）、索引合法、降面只减不增且表面积守恒，
 *    并校验物理 MJCF 的视觉网格剥离。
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

// 与 scripts/pack-meshes.mjs 的 RENDER_MIN_TRIANGLES 保持一致：≤2000 面的网格不降面。
const RENDER_MIN_TRIANGLES = 2000;
const AREA_GAIN_TOLERANCE = 0.02;
const AREA_LOSS_TOLERANCE = 0.15;

const robotDirectory = (key) => new URL(`../public/robot/${key}/`, import.meta.url);
const renderSource = (key, file) => {
  const visual = new URL(`visual/${file}`, robotDirectory(key));
  return existsSync(visual) ? visual : new URL(file, robotDirectory(key));
};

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

/** 原顶点按 x 排序后的索引表，配合二分把"邻域内找原顶点"压到 O(log n)。 */
function sourceVerticesByX(positions) {
  const order = new Array(positions.length / 3);
  for (let i = 0; i < order.length; i += 1) order[i] = i;
  order.sort((a, b) => positions[a * 3] - positions[b * 3]);
  return order;
}

function hasSourceVertex(positions, order, x, y, z, bound) {
  let low = 0;
  let high = order.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (positions[order[middle] * 3] < x - bound) low = middle + 1;
    else high = middle;
  }
  for (let i = low; i < order.length; i += 1) {
    const vertex = order[i] * 3;
    if (positions[vertex] > x + bound) break;
    if (Math.abs(positions[vertex + 1] - y) <= bound && Math.abs(positions[vertex + 2] - z) <= bound) return true;
  }
  return false;
}

/** 三角形汤（indices 为 null）或索引化网格的表面积。 */
function areaOf(positions, indices) {
  const corners = indices ? indices.length : positions.length / 3;
  let total = 0;
  for (let corner = 0; corner < corners; corner += 3) {
    const a = (indices ? indices[corner] : corner) * 3;
    const b = (indices ? indices[corner + 1] : corner + 1) * 3;
    const c = (indices ? indices[corner + 2] : corner + 2) * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    total += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return total;
}

for (const { key, mjcf } of ROBOTS) {
  test(`${key}：网格包覆盖 MJCF 声明的全部网格`, async () => {
    const xml = readFileSync(new URL(mjcf, robotDirectory(key)), "utf8");
    const declared = meshDeclarations(xml);
    const pack = await loadPack(key);
    assert.equal(pack.size, declared.length, "网格数量应与 MJCF 声明一致");
    for (const { name } of declared) assert.ok(pack.has(name), `网格包缺少 ${name}`);
  });

  test(`${key}：网格包顶点全部取自原 STL、索引合法、降面只减不增`, async () => {
    const xml = readFileSync(new URL(mjcf, robotDirectory(key)), "utf8");
    const pack = await loadPack(key);
    let triangles = 0;
    let sourceTriangles = 0;
    for (const { name, file } of meshDeclarations(xml)) {
      const stl = readStl(new Uint8Array(readFileSync(renderSource(key, file))));
      const mesh = pack.get(name);
      // 降面只做减法：面数不超过原 STL；≤2000 面的小件原样保留，大的不跌破下限
      // （meshoptimizer 凑够目标面数后可能再合并一簇，实测 2100 -> 1994，故留 10% 余量）。
      if (stl.count <= RENDER_MIN_TRIANGLES) {
        assert.equal(mesh.triangles, stl.count, `${name} 只有 ${stl.count} 面，不应降面`);
      } else {
        assert.ok(mesh.triangles <= stl.count, `${name} 面数 ${mesh.triangles} 不应超过 STL 的 ${stl.count}`);
        assert.ok(
          mesh.triangles >= RENDER_MIN_TRIANGLES * 0.9,
          `${name} 面数 ${mesh.triangles} 跌破下限 ${RENDER_MIN_TRIANGLES}`,
        );
      }
      // 简化只挑已有顶点（meshoptimizer 不挪动顶点），所以每个打包顶点都必须落在
      // 原 STL 某个顶点的量化步长邻域里：不凭空造点，也不会把顶点挪出包围盒。
      const bound = maxSpan(stl.positions) / 65535 + 1e-9;
      const order = sourceVerticesByX(stl.positions);
      const vertexCount = mesh.positions.length / 3;
      for (let vertex = 0; vertex < vertexCount; vertex += 1) {
        const x = mesh.positions[vertex * 3];
        const y = mesh.positions[vertex * 3 + 1];
        const z = mesh.positions[vertex * 3 + 2];
        assert.ok(
          hasSourceVertex(stl.positions, order, x, y, z, bound),
          `${name} 第 ${vertex} 个顶点 (${x}, ${y}, ${z}) 不在原 STL 顶点表内`,
        );
      }
      assert.equal(mesh.positions.length % 3, 0, "顶点表应为 3 的倍数");
      for (let index = 0; index < mesh.indices.length; index += 1) {
        assert.ok(mesh.indices[index] < vertexCount, `${name} 索引越界`);
      }
      // 表面积守恒：降面把表面削掉一块或拉出跨缝长条时面积会明显跑偏。
      // 方向不对称：细碎特征（螺纹、散热槽）被抹平会掉面积，实测最多 -11%；
      // 面积变大才是"三角形横跨缝隙"的信号，实测最多 +0.13%，所以给更严的 2%。
      const sourceArea = areaOf(stl.positions, null);
      const packedArea = areaOf(mesh.positions, mesh.indices);
      const delta = (packedArea - sourceArea) / sourceArea;
      assert.ok(delta <= AREA_GAIN_TOLERANCE, `${name} 表面积增大 ${(delta * 100).toFixed(2)}% 超过 ${AREA_GAIN_TOLERANCE * 100}%`);
      assert.ok(delta >= -AREA_LOSS_TOLERANCE, `${name} 表面积减少 ${(-delta * 100).toFixed(2)}% 超过 ${AREA_LOSS_TOLERANCE * 100}%`);
      triangles += mesh.triangles;
      sourceTriangles += stl.count;
    }
    assert.ok(triangles > 0);
    // 兜底：整包降面后至少还剩 5% 的面，防止误差上限被调坏后把机器人削成纸片。
    assert.ok(triangles >= sourceTriangles * 0.05, `整包面数 ${triangles} / ${sourceTriangles} 低于 5%`);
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
    assert.deepEqual([...new Set(remaining)].sort(), [...stripped.physicsMeshFiles].sort().map((file) => {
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
    bridge: { geoms: 23, files: ["foot_forefoot_collision.STL", "foot_heel_collision.STL", "foot_upper_collision.STL", "left_fist_collision.STL", "right_fist_collision.STL"] },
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
