import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import loadMujoco from "@mujoco/mujoco";

import {
  elementBoxes,
  normalizeTerrainElement,
  profileBoxes,
  terrainBoxes,
  terrainState,
} from "../src/simulator/terrain-model.js";

function usePreset(t, kind) {
  const saved = { kind: terrainState.kind, seed: terrainState.seed, height: terrainState.height, elements: terrainState.elements };
  terrainState.kind = kind;
  terrainState.seed = 7;
  terrainState.height = .28; // 新预设使用固定评测参数，不受全局高台高度影响。
  terrainState.elements = [];
  t.after(() => Object.assign(terrainState, saved));
}

const top = (definition) => definition.z + definition.sz;
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("随机方块固定种子、连续支撑且高度对齐训练分布", (t) => {
  usePreset(t, "boxes");
  const definitions = profileBoxes();
  assert.ok(definitions.length > 10);
  assert.ok(definitions.length <= 30);
  assert.deepEqual(new Set(definitions.map((definition) => definition.label)), new Set(["随机方块"]));
  assert.ok(definitions.every((definition) => definition.type !== "ramp"));
  assert.ok(definitions.every((definition) => top(definition) >= .01 && top(definition) <= .08));
  assert.ok(definitions.every((definition) => definition.x - definition.sx >= 1.125));
  assert.deepEqual(profileBoxes(), definitions);
  assert.equal(terrainBoxes().length, definitions.length + 1);
});

test("综合障碍是固定顺序的 L8 完整组合赛道", (t) => {
  usePreset(t, "obstacle_mix");
  const definitions = profileBoxes();
  assert.deepEqual(profileBoxes(), definitions);
  const labels = ["综合·粗糙", "综合·随机方块", "综合·台阶", "综合·上坡", "综合·下坡", "综合·矮墙"];
  for (const label of labels) assert.ok(definitions.some((definition) => definition.label === label), label);
  assert.ok(definitions.length < 96);
  assert.ok(definitions.every((definition) => definition.x - definition.sx >= 1));

  const section = (label) => definitions.filter((definition) => definition.label === label);
  const minX = (label) => Math.min(...section(label).map((definition) => definition.x - definition.sx));
  const maxX = (label) => Math.max(...section(label).map((definition) => definition.x + definition.sx));
  assert.ok(maxX("综合·粗糙") < minX("综合·随机方块"));
  assert.ok(maxX("综合·随机方块") < minX("综合·台阶"));
  assert.ok(maxX("综合·台阶") < minX("综合·上坡"));
  assert.ok(maxX("综合·下坡") < minX("综合·矮墙"));
  assert.ok(maxX("综合·矮墙") < 8.4); // 后面保留超过 1.5 m 的平地恢复区。

  for (const definition of section("综合·粗糙")) {
    assert.ok(top(definition) > 0 && top(definition) <= .024 + 1e-9);
    near(top(definition) * 1000, Math.round(top(definition) * 1000));
  }
  for (const definition of section("综合·随机方块")) {
    assert.ok(top(definition) > 0 && top(definition) <= .064 + 1e-9);
    near(top(definition) * 1000, Math.round(top(definition) * 1000));
  }
  assert.deepEqual(section("综合·台阶").sort((a, b) => a.x - b.x).map((definition) => Number(top(definition).toFixed(2))),
    [.08, .16, .24, .16, .08]);
  near(top(section("综合·上坡")[0]), .128);
  near(top(section("综合·下坡")[0]), .128);
  near(section("综合·上坡")[0].yaw, 0);
  near(section("综合·下坡")[0].yaw, Math.PI);
  near(top(section("综合·矮墙")[0]), .08);
});

test("随机方块编辑元素复用同一套连续几何", (t) => {
  usePreset(t, "flat");
  const definitions = elementBoxes({ kind: "boxes", x: 2, y: 0, yaw: 0, length: .45, width: .45, height: .08, columns: 3, rows: 5 });
  assert.ok(definitions.length > 0);
  assert.ok(definitions.every((definition) => definition.label === "随机方块" && top(definition) <= .08));
});

test("旧梅花桩存档仅保留内部解析兼容", (t) => {
  usePreset(t, "flat");
  const legacy = normalizeTerrainElement({ kind: "stepping_stones", x: 2, y: 1, height: .14 });
  assert.equal(legacy.kind, "stones");
  assert.ok(elementBoxes(legacy).every((definition) => definition.label === "梅花桩"));
});

test("场景卡片移除梅花桩并暴露随机方块", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(!html.includes('data-scene-preset="stones"'));
  assert.ok(html.includes('data-scene-preset="boxes"'));
  assert.ok(html.includes('<span class="nm">随机方块</span>'));
  assert.ok(html.includes('data-scene-preset="obstacle_mix"'));
});

test("无限地面在原点及 ±1000 米处都提供真实碰撞", async (t) => {
  usePreset(t, "flat");
  const [ground, ...obstacles] = terrainBoxes();
  assert.equal(ground.type, "plane");
  assert.equal(ground.z, 0);
  assert.deepEqual(obstacles, profileBoxes());

  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const wasmPath = path.join(projectRoot, "node_modules/@mujoco/mujoco/mujoco.wasm");
  const mujoco = await loadMujoco({ locateFile: (file) => (file === "mujoco.wasm" ? wasmPath : file) });
  const model = mujoco.MjModel.from_xml_string(`<mujoco>
    <option timestep="0.002"/>
    <worldbody>
      <geom name="ground" type="${ground.type}" pos="0 0 ${ground.z}" size="0 0 0.01" friction="0.9 0.1 0.1"/>
      <body name="probe" pos="0 0 0.2"><freejoint/><geom name="probe_geom" type="sphere" size="0.05" mass="1"/></body>
    </worldbody>
  </mujoco>`);
  const data = new mujoco.MjData(model);
  t.after(() => { data.free?.(); model.free?.(); });
  for (const [x, y] of [[0, 0], [40, -25], [1000, 750], [-1000, -750]]) {
    mujoco.mj_resetData(model, data);
    data.qpos[0] = x;
    data.qpos[1] = y;
    data.qpos[2] = .2;
    for (let step = 0; step < 250; step += 1) mujoco.mj_step(model, data);
    assert.ok(data.ncon > 0, `(${x}, ${y}) 应有地面接触`);
    assert.ok(Math.abs(data.qpos[2] - .05) < .003, `(${x}, ${y}) 的球心高度 ${data.qpos[2]} 应接近 0.05`);
  }
});
