import assert from "node:assert/strict";
import { contactForceInFrame } from "../src/simulator/contact-force.js";
import { createMlpSession } from "../src/simulator/mlp-policy.js";
import { readFileSync as read } from "node:fs";
import loadMujoco from "@mujoco/mujoco";
import * as ort from "onnxruntime-web";
import { stripVisualMeshes } from "../src/simulator/physics-xml.js";
import { inlinePhysicsMeshes } from "../src/simulator/physics-inline.js";
import { createBridgeRecovery } from "../src/simulator/bridge-recovery.js";
import { createPolicyRuntime } from "../src/simulator/policy-runtime.js";
import { bridgeRecoveryAssets, policies } from "../src/simulator/config.js";
import * as THREE from "three";
import { sampleBridge, routeBridge, bridgeInference } from "../src/simulator/bridge-getup.js";

ort.env.wasm.numThreads = 1;
const mj = await loadMujoco({ locateFile: (file) => "node_modules/@mujoco/mujoco/" + file });
const dir = "public/robot/bridge/";
const m = JSON.parse(read("src/simulator/bridge-getup-config.json"));
const { xml, physicsMeshFiles } = stripVisualMeshes(read(dir + "bridge.xml", "utf8"));
const scene = inlinePhysicsMeshes(
  xml,
  physicsMeshFiles.map((file) => ({ file, bytes: read(dir + file) })),
).xml;
const model = mj.MjModel.from_xml_string(
  scene.replace(
    "<worldbody>",
    '<worldbody><geom name="floor" type="plane" size="0 0 .01" friction=".9 .1 .1"/>',
  ),
);
const data = new mj.MjData(model);
const experts = {};
for (const name of m.actors) {
  const [network, reference] = bridgeRecoveryAssets(name);
  const session = await ort.InferenceSession.create(read("public/" + network), {
    executionProviders: ["wasm"],
  });
  experts[name] = bridgeInference(ort, session, new Float32Array(read("public/" + reference).buffer));
}
const activePolicy = policies.bridgeWalk;
const policySession = createMlpSession(read("public" + activePolicy.file));
const jointAddresses = m.names.map((name, i) => ({ qpos: 7 + i, dof: 6 + i }));
const actuatorAddresses = m.names.map((name) => model.actuator(name + "_ctrl").id);
assert.deepEqual(
  actuatorAddresses,
  m.names.map((_, i) => i),
);
for (const [i, name] of m.names.entries()) assert.equal(model.jnt(name).qposadr, 7 + i);
const feet = ["left", "right"].map((side) => model.body(side + "_ankle_roll_link").id);
function bothFeetLoaded() {
  const contacts = data.contact,
    load = [0, 0],
    force = new Float64Array(6);
  try {
    for (let i = 0; i < contacts.size(); i++) {
      const c = contacts.get(i);
      try {
        if (c.geom1 !== 0 && c.geom2 !== 0) continue;
        const foot = feet.indexOf(model.geom_bodyid[c.geom1 + c.geom2]);
        if (foot >= 0)
          load[foot] += contactForceInFrame(data.efc_force, c.efc_address, c.dim, model.opt.cone, force)[0];
      } finally {
        c.delete?.();
      }
    }
  } finally {
    contacts.delete?.();
  }
  return Math.min(...load) > 1;
}
function walk() {
  const simulation = {
    action: new Float32Array(21),
    command: [0, 0, 0],
    actionHistory: [],
    origoHistory: [],
    m1EduHistory: [],
    supermimicHistory: [],
    bridgeHistory: [],
    bridgeWalkFrames: [],
  };
  const runtime = createPolicyRuntime({
    ort,
    THREE,
    getContext: () => ({
      activePolicy,
      policySession,
      simulation,
      jointAddresses,
      actuatorAddresses,
      model,
      data,
    }),
  });
  return async (speed) => {
    simulation.command[0] = speed;
    await runtime.step(() => true);
    for (let j = 0; j < 10; j++) {
      runtime.applyControl(j);
      mj.mj_step(model, data);
    }
  };
}
// Captured after a 67.5° drag while walking. The right elbow is pinned against the ground.
const pinned = JSON.parse(read("tests/bridge-pinned-shoulder.json"));
const shoulder = m.names.indexOf("right_shoulder_roll_joint");
assert.ok(shoulder >= 0 && pinned.qpos[7 + shoulder] > m.hi[shoulder]);
const margin = model.jnt_margin[shoulder + 1];
const leftShoulder = m.names.indexOf("left_shoulder_roll_joint");
assert.ok(leftShoulder >= 0);
const leftMargin = model.jnt_margin[leftShoulder + 1];
const starts = [...JSON.parse(read("tests/bridge-starts.json")), pinned];
for (const [i, start] of starts.entries()) {
  mj.mj_resetData(model, data);
  data.qpos.set(start.qpos);
  data.qvel.set(start.qvel);
  mj.mj_forward(model, data);
  const sample = sampleBridge(data),
    actor = routeBridge(sample);
  let hold = 0,
    tick = 0,
    handover;
  try {
    if (actor !== start.expert) throw Error("route");
    const episode = createBridgeRecovery(m, async (name) => experts[name]);
    for (; tick < 850 && hold < 101; tick++) {
      if (!(await episode.update(data, true))) break;
      if (episode.error) throw episode.error;
      if (start === pinned && episode.phase === "prepare") {
        assert.ok(data.qpos[7 + shoulder] <= m.hi[shoulder]);
      }
      if (episode.phase === "rise") {
        assert.equal(episode.expert, actor);
        handover ??= tick;
      }
      for (let j = 0; j < 10; j++) {
        episode.control(data, j, true);
        episode.stepPhysics(mj, model, data);
        assert.equal(model.jnt_margin[shoulder + 1], margin);
        assert.equal(model.jnt_margin[leftShoulder + 1], leftMargin);
        if (
          episode.phase === "hold" &&
          !(
            bothFeetLoaded() &&
            data.qpos[2] > 0.39 &&
            -sampleBridge(data).g[2] > 0.9 &&
            Math.hypot(...data.qvel.subarray(0, 3)) < 0.35 &&
            Math.hypot(...data.qvel.subarray(3, 6)) < 1
          )
        )
          throw Error("stand");
      }

      if (episode.phase === "hold") hold++;
    }
    assert.equal(episode.phase, "walk");
    assert.equal(hold, 100);
    const step = walk(),
      origin = data.qpos.slice(0, 2);
    for (let t = 0; t < 200; t++) {
      await step(t < 50 ? 0 : 0.25);
      assert.ok(-sampleBridge(data).g[2] > 0.85);
    }
    assert.ok(Math.hypot(data.qpos[0] - origin[0], data.qpos[1] - origin[1]) > 0.2);
    console.log(i + 1, actor, "handover", (handover * 0.02).toFixed(2), "s, held 2 s");
  } catch (e) {
    console.log(i + 1, actor, e.message, tick, handover, data.qpos[2], sampleBridge(data).g);
    process.exitCode = 1;
  }
}
// A second drag after stable standing must not be judged by the old expert.
for (const name of m.actors) {
  const start = starts.find((s) => s.expert === name);
  mj.mj_resetData(model, data);
  data.qpos.set(start.qpos);
  data.qvel.set(start.qvel);
  mj.mj_forward(model, data);
  const recovery = createBridgeRecovery(m, async (actor) => experts[actor]);
  for (let t = 0; t < 850 && recovery.phase !== "hold"; t++) {
    assert.ok(await recovery.update(data, true));
    assert.ifError(recovery.error);
    for (let j = 0; j < 10; j++) {
      recovery.control(data, j, true);
      recovery.stepPhysics(mj, model, data);
    }
  }
  assert.equal(recovery.phase, "hold");
  assert.equal(await recovery.update(data, true, true), false);
  assert.equal(recovery.phase, "walk");
  assert.equal(recovery.expert, undefined);
  data.qpos.set(start.qpos);
  data.qvel.set(start.qvel);
  data.time += 0.02;
  assert.ok(await recovery.update(data, true));
  assert.equal(recovery.phase, "waiting");
  assert.ifError(recovery.error);
}
// Apply identical velocity disturbances after 2.4 seconds of walking.
for (const [x, y] of [
  [4, 0],
  [-4, 0],
  [0, 2],
  [0, -3],
  [3, 0],
  [-3, 0],
  [0, 1.5],
  [0, -4],
]) {
  mj.mj_resetData(model, data);
  data.qpos.set(activePolicy.defaultPose, 7);
  data.qpos[2] = 0.46;
  mj.mj_forward(model, data);
  const step = walk();
  const recovery = createBridgeRecovery(m, async (name) => experts[name]);
  for (let t = 0; t < 120; t++) await step(0.25);
  data.qvel[0] += x;
  data.qvel[1] += y;
  let fell = false;
  for (let t = 0; t < 1100; t++) {
    if (await recovery.update(data, t > 80)) {
      fell = true;
      if (recovery.error) throw recovery.error;
      for (let j = 0; j < 10; j++) {
        recovery.control(data, j, t > 80);
        recovery.stepPhysics(mj, model, data);
      }
    } else if (fell) break;
    else await step(t > 80 ? 0 : 0.25);
  }
  assert.ok(fell && recovery.phase === "walk" && data.qpos[2] > 0.39);
  const resume = walk();
  for (let j = 0; j < 100; j++) await resume(0);
  assert.ok(-sampleBridge(data).g[2] > 0.9 && data.qpos[2] > 0.39);
  console.log("impact", x, y, "Walk resumed");
}
// Five falls, one controller. Start each new pull after the robot is upright
// but before the previous expert has finished its rise. Inject a repeatable
// impact and landing so only the controller's retry accounting is under test.
{
  const recovery = createBridgeRecovery(m, async (name) => experts[name]);
  mj.mj_resetData(model, data);
  for (let round = 0; round < 5; round++) {
    const start = starts.find((s) => s.expert === (round % 2 ? "F15L" : "K27"));
    data.qpos.set(start.qpos);
    data.qvel.set(start.qvel);
    data.qacc_warmstart.fill(0);
    mj.mj_forward(model, data);
    let pulled = false;
    for (let t = 0; t < 1100; t++) {
      const drag = round < 4 && recovery.phase === "rise" &&
        data.qpos[2] > 0.39 && -sampleBridge(data).g[2] > 0.9;
      if (!(await recovery.update(data, true, drag))) break;
      assert.ifError(recovery.error);
      if (drag) {
        data.qvel[6] = 2 * m.rpm[0] * Math.PI / 30;
        recovery.control(data, 1, true);
        assert.equal(recovery.phase, "waiting");
        data.time += 0.02;
        pulled = true;
        break;
      }
      for (let j = 0; j < 10; j++) {
        recovery.control(data, j, true);
        recovery.stepPhysics(mj, model, data);
      }
    }
    assert.equal(pulled, round < 4);
  }
  assert.equal(recovery.phase, "walk");
  assert.ok(data.qpos[2] > 0.39 && -sampleBridge(data).g[2] > 0.9);
  console.log("Five consecutive falls: Walk resumed");
}
// Interrupt six attempts during a single fall, then allow normal recovery.
{
  const recovery = createBridgeRecovery(m, async (name) => experts[name]);
  const start = starts.find((s) => s.expert === "F15L");
  mj.mj_resetData(model, data);
  data.qpos.set(start.qpos);
  data.qvel.set(start.qvel);
  mj.mj_forward(model, data);
  let interruptions = 0;
  for (let t = 0; t < 2000; t++) {
    if (!(await recovery.update(data, true))) break;
    assert.ifError(recovery.error);
    for (let j = 0; j < 10; j++) {
      if (j === 1 && recovery.phase === "prepare" && interruptions < 6) {
        const velocity = data.qvel[6];
        data.qvel[6] = 2 * m.rpm[0] * Math.PI / 30;
        recovery.control(data, j, true);
        data.qvel[6] = velocity;
        assert.equal(recovery.phase, "waiting");
        interruptions++;
      }
      recovery.control(data, j, true);
      recovery.stepPhysics(mj, model, data);
    }
  }
  assert.equal(interruptions, 6);
  assert.equal(recovery.phase, "walk");
  assert.ok(data.qpos[2] > 0.39 && -sampleBridge(data).g[2] > 0.9);
  console.log("Six interrupted attempts in one fall: Walk resumed");
}
data.delete();
model.delete();
