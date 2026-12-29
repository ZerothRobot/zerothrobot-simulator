import test from "node:test";
import assert from "node:assert/strict";
import { createRiseGate, createBridgeRecovery } from "../src/simulator/bridge-recovery.js";
import { readFileSync } from "node:fs";
import {
  applyBridgeRise,
  checkTravel,
  createBridgeRise,
  settledBridge,
  routeBridge,
} from "../src/simulator/bridge-getup.js";

const fallen = (tilt = 90, speed = 0, gyro = 0) => ({
  g: [Math.sin((tilt * Math.PI) / 180), 0, -Math.cos((tilt * Math.PI) / 180)],
  v: [-speed, ...Array(20).fill(0)],
  w: [gyro, 0, 0],
});

test("Bridge tilt endpoints are inclusive, velocity limits are strict", () => {
  for (const angle of [31.8, 90, 148.2]) assert.ok(settledBridge(fallen(angle)));
  for (const angle of [31.79, 148.21, 0, 180]) assert.ok(!settledBridge(fallen(angle)));
  assert.ok(!settledBridge(fallen(90, 0.5)));
  assert.ok(!settledBridge(fallen(90, 0, 0.25)));
  assert.ok(!settledBridge({ ...fallen(), w: [0.2, 0.2, 0] }));
  assert.equal(routeBridge({ g: [0.5, 0, 0] }), "F15L");
  assert.equal(routeBridge({ g: [0.499, 0, 0] }), "K27");
});

test("Bridge needs a new 500 ms after every interruption, including a single substep", () => {
  for (const [sample, centered] of [
    [fallen(10), true],
    [fallen(90, 0.51), true],
    [fallen(90, 0, 0.25), true],
    [fallen(), false],
  ]) {
    const gate = createRiseGate();
    assert.equal(gate.update(fallen(), 0, true), false);
    assert.equal(gate.update(sample, 0.498, centered), false);
    assert.equal(gate.update(fallen(), 0.5, true), false);
    assert.equal(gate.update(fallen(), 0.998, true), false);
    assert.equal(gate.update(fallen(), 1, true), true);
    gate.reset();
    assert.equal(gate.update(fallen(), 2, true), false);
  }
});

test("Walk releases a falling robot even with held input, no model loads before neutral", async () => {
  let loads = 0;
  const recovery = createBridgeRecovery({}, async () => {
    loads++;
    throw Error("offline");
  });
  const data = { qpos: new Float64Array(28), qvel: new Float64Array(27), time: 0 };
  data.qpos[3] = 1;
  assert.equal(await recovery.update(data, true), false);
  data.qpos[3] = data.qpos[5] = Math.SQRT1_2;
  for (let i = 0; i < 50; i++) {
    data.time = i * 0.02;
    assert.equal(await recovery.update(data, false), true);
  }
  assert.equal(recovery.phase, "center");
  for (let i = 50; i < 75; i++) {
    data.time = i * 0.02;
    await recovery.update(data, true);
  }
  assert.equal(loads, 0);
  data.time = 1.5;
  await recovery.update(data, true);
  assert.equal(loads, 1);
  await recovery.update(data, true);
  assert.equal(recovery.phase, "failed");
  recovery.reset();
  assert.equal(recovery.phase, "walk");
});

const config = JSON.parse(
  readFileSync(new URL("../src/simulator/bridge-getup-config.json", import.meta.url)),
);

test("Simulator soft stops are optional and do not modify active PD control", () => {
  const data = { qpos: new Float64Array(28), qvel: new Float64Array(27), ctrl: new Float64Array(21) };
  data.qpos.set(config.hi, 7);
  data.qvel.fill(0.2, 6);
  applyBridgeRise(data, config, null);
  assert.ok(data.ctrl.every((torque) => torque === -0.1));
  applyBridgeRise(data, config, null, true);
  assert.ok(data.ctrl[0] < -0.1);
  applyBridgeRise(data, config, config.hi, true);
  assert.equal(data.ctrl[0], -config.kd[0] * 0.2);
});

test("Invalid sensor timing latches the episode fault", async () => {
  const sample = { ...fallen(), q: config.base[0] };
  const episode = createBridgeRise(config, sample, () => assert.fail("unexpected inference"));
  await episode.step(sample, 20_000_000);
  await assert.rejects(episode.step(sample, 80_000_001), /stale feedback/);
  await assert.rejects(episode.step(sample, 40_000_000), /episode faulted/);
});

test("Only the simulator tolerates impact feedback at both control rates", async () => {
  const recovery = createBridgeRecovery(config, async () => () => assert.fail("unexpected inference"));
  const data = { qpos: new Float64Array(28), qvel: new Float64Array(27), ctrl: new Float64Array(21), time: 0 };
  data.qpos[3] = data.qpos[5] = Math.SQRT1_2;
  for (const time of [0, 0.5, 0.52]) {
    data.time = time;
    await recovery.update(data, true);
  }
  data.qpos[7] = config.hi[0] + 4.9 * Math.PI / 180;
  assert.throws(() => checkTravel(config, Array.from(data.qpos.slice(7)), data.qvel.slice(6)), /travel/);
  data.qvel[6] = config.rpm[0] * Math.PI / 30 * 1.49;
  assert.throws(() => checkTravel(config, Array(21).fill(0), data.qvel.slice(6)), /speed/);
  recovery.control(data, 1, true);
  assert.equal(recovery.phase, "prepare");
  data.time = 0.54;
  await recovery.update(data, true);
  assert.equal(recovery.phase, "prepare");
  data.qpos[7] = config.hi[0] + 5.1 * Math.PI / 180;
  recovery.control(data, 1, true);
  assert.equal(recovery.phase, "waiting");
});

test("Motion faults discard the episode and require fresh neutral, stable feedback", async () => {
  for (const fault of ["travel", "speed"]) {
    let loads = 0;
    const recovery = createBridgeRecovery(config, async () => {
      loads++;
      return () => assert.fail("unexpected inference");
    });
    const data = { qpos: new Float64Array(28), qvel: new Float64Array(27), ctrl: new Float64Array(21), time: 0 };
    data.qpos[3] = data.qpos[5] = Math.SQRT1_2;
    for (const time of [0, 0.5, 0.52]) {
      data.time = time;
      await recovery.update(data, true);
    }
    assert.equal(recovery.phase, "prepare");
    data.time = 0.54;
    if (fault === "travel") {
      data.qpos[7] = config.hi[0] + 5.1 * Math.PI / 180;
      await recovery.update(data, true);
      data.qpos[7] = 0;
    } else {
      data.qvel[6] = config.rpm[0] * Math.PI / 30 * 1.51;
      recovery.control(data, 1, true);
      data.qvel[6] = 0;
    }
    assert.equal(recovery.phase, "waiting");
    assert.equal(recovery.expert, undefined);
    assert.ifError(recovery.error);
    for (const time of [0.56, 0.9, 1, 1.48]) {
      data.time = time;
      await recovery.update(data, time !== 0.9);
      assert.equal(loads, 1);
    }
    data.time = 1.5;
    await recovery.update(data, true);
    assert.equal(loads, 2);
  }
});

test("Repeated timeouts back off without locking out later attempts", async () => {
  let loads = 0;
  const recovery = createBridgeRecovery(config, async () => {
    loads++;
    return () => assert.fail("unexpected inference");
  });
  const data = { qpos: new Float64Array(28), qvel: new Float64Array(27), time: 0 };
  data.qpos[3] = data.qpos[4] = Math.SQRT1_2;
  data.qpos.set(config.base[1], 7);
  for (let fall = 1; fall <= 2; fall++) {
    recovery.reset();
    const initialLoads = loads;
    let waitStart = 0;
    for (let t = 0; t < 2400 && loads - initialLoads < 7; t++) {
      const before = loads;
      data.time = 0.02 * t;
      await recovery.update(data, true);
      assert.ifError(recovery.error);
      if (loads !== before) {
        const delay = t - waitStart;
        if (before - initialLoads < 4) assert.ok(delay >= 25 && delay <= 26);
        else assert.ok(delay >= 100 && delay <= 101);
      }
      if (recovery.phase !== "waiting") waitStart = t + 1;
    }
    assert.equal(loads, 7 * fall);
    assert.equal(recovery.phase, "loading");
  }
});
