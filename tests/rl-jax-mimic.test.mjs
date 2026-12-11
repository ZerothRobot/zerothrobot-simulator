import assert from "node:assert/strict";
import test from "node:test";

import {
  RL_JAX_MIMIC_INPUT_SIZE,
  addRlJaxMimicReferenceResidual,
  appendRlJaxMimicGoal,
  buildRlJaxMimicFrame,
  pushRlJaxMimicHistory,
} from "../src/simulator/rl-jax-mimic.js";
import { buildSuperMimicGoal } from "../src/simulator/supermimic.js";
import { validateSimulatorCatalog } from "../src/simulator/catalog-validation.js";
import { policies, robots } from "../src/simulator/config.js";

const addresses = Array.from({ length: 21 }, (_, index) => ({ qpos: 7 + index, dof: 6 + index }));

test("Mimic frame removes the three command channels and preserves JAX ordering", () => {
  const qpos = new Float32Array(28);
  const qvel = new Float32Array(27);
  qpos[3] = 1;
  for (let index = 0; index < 21; index += 1) {
    qpos[7 + index] = index + 1;
    qvel[6 + index] = 100 + index;
  }
  qvel.set([9, 8, 7], 3);
  const action = Float32Array.from({ length: 21 }, (_, index) => -index);
  const frame = buildRlJaxMimicFrame({ qpos, qvel, jointAddresses: addresses, defaultPose: Array(21).fill(0), action });
  assert.equal(frame.length, 69);
  assert.deepEqual(Array.from(frame.slice(0, 6)), [9, 8, 7, 0, -0, -1]);
  assert.equal(frame[6], 1);
  assert.equal(frame[27], 100);
  assert.equal(frame[48], -0);
  assert.equal(frame[68], -20);
});

test("Mimic history backfills oldest frame and appends the 570D goal", () => {
  const history = [];
  const first = pushRlJaxMimicHistory(history, new Float32Array(69).fill(1));
  const second = pushRlJaxMimicHistory(history, new Float32Array(69).fill(2));
  assert.deepEqual(Array.from(second.slice(0, 276)), [
    ...Array(207).fill(1), ...Array(69).fill(2),
  ]);
  const goal = new Float32Array(570).fill(3);
  appendRlJaxMimicGoal(second, goal);
  assert.equal(second.length, RL_JAX_MIMIC_INPUT_SIZE);
  assert.ok(second.slice(276).every((value) => value === 3));
  assert.equal(first[0], 1);
});

test("Mimic action adds the next reference residual in normalized action units", () => {
  const goal = new Float32Array(570);
  goal.set(Array.from({ length: 21 }, (_, index) => 0.1 * index), 15);
  const defaultPose = Array(21).fill(0.05);
  const actionScale = Array(21).fill(0.25);
  const action = addRlJaxMimicReferenceResidual(new Float32Array(21).fill(0.01), goal, defaultPose, actionScale);
  assert.ok(Math.abs(action[1] - 0.21) < 1e-6);
  assert.ok(Math.abs(action[2] - 0.61) < 1e-6);
});

test("Mimic future goal holds all final-frame channels instead of zeroing velocities", () => {
  const data = new Float32Array(2 * 55);
  data.set([0, 0, 0.4, 1, 0, 0, 0], 0);
  data.set([0.02, 0, 0.4, 1, 0, 0, 0], 55);
  data.set([1, 2, 3], 55 + 7);
  data.set([4, 5, 6], 55 + 10);
  data.fill(7, 55 + 13, 55 + 34);
  data.fill(8, 55 + 34, 110);
  const clip = { frames: 2, data };
  const goal = buildSuperMimicGoal(clip, 1, 2, true);
  assert.deepEqual(Array.from(goal.slice(57 + 9, 57 + 15)), [1, 2, 3, 4, 5, 6]);
  assert.ok(goal.slice(57 + 36, 114).every((value) => Math.abs(value - 0.8) < 1e-6));
});

test("Mimic policy catalog entry satisfies simulator contract", () => {
  assert.deepEqual(validateSimulatorCatalog(robots, policies), []);
  assert.equal(policies.origoRlJaxMimic.inputSize, 846);
  assert.equal(policies.origoRlJaxMimic.referenceSkip, true);
});
