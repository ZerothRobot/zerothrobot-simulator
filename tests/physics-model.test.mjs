// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    用 MuJoCo WASM 编译"完整 MJCF"与"物理专用 MJCF"，证明剥离纯视觉网格后
 *    模型结构、质量、惯量完全不变。这是网格压缩方案成立的前提。
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import loadMujoco from "@mujoco/mujoco";

import { stripVisualMeshes } from "../src/simulator/physics-xml.js";

const ROBOTS = [
  { key: "bridge", mjcf: "public/robot/bridge/bridge.xml" },
  { key: "origo", mjcf: "public/robot/origo/origo.xml" },
  { key: "m1_edu", mjcf: "public/robot/m1_edu/m1_edu.xml" },
];

const mujoco = await loadMujoco({
  locateFile: (file) => `node_modules/@mujoco/mujoco/${file}`,
  print: () => {},
  printErr: () => {},
});

function mount(files, directory) {
  const vfs = new mujoco.MjVFS();
  for (const file of files) vfs.addBuffer(file, new Uint8Array(readFileSync(directory + file)));
  return vfs;
}

for (const { key, mjcf } of ROBOTS) {
  test(`${key}：剥离视觉网格后物理模型完全不变`, () => {
    const directory = mjcf.slice(0, mjcf.lastIndexOf("/") + 1);
    const xml = readFileSync(mjcf, "utf8");
    const allMeshes = [...xml.matchAll(/<mesh\b[^>]*\bfile="([^"]+)"[^>]*\/?>/g)].map((match) => match[1]);
    const stripped = stripVisualMeshes(xml);

    const full = mujoco.MjModel.from_xml_string(xml, mount(allMeshes, directory));
    const physics = mujoco.MjModel.from_xml_string(stripped.xml, mount(stripped.physicsMeshFiles, directory));

    assert.equal(physics.nbody, full.nbody, "body 数应一致");
    assert.equal(physics.nq, full.nq, "qpos 维数应一致");
    assert.equal(physics.nv, full.nv, "qvel 维数应一致");
    assert.equal(physics.na, full.na, "actuator 状态维数应一致");
    assert.equal(physics.nu, full.nu, "执行器数应一致");
    assert.ok(physics.ngeom < full.ngeom, "应当移除视觉 geom");
    assert.equal(physics.ngeom, full.ngeom - stripped.removedGeoms, "移除的 geom 数应与剥离统计一致");

    for (let body = 0; body < full.nbody; body += 1) {
      assert.equal(physics.body_mass[body], full.body_mass[body], `body ${body} 质量变化`);
      for (let axis = 0; axis < 3; axis += 1) {
        assert.equal(physics.body_inertia[body * 3 + axis], full.body_inertia[body * 3 + axis], `body ${body} 惯量变化`);
      }
    }

    full.delete();
    physics.delete();
  });
}
