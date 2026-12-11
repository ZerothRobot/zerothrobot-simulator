import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { RoboRigoPolicy } from "../src/simulator/rl-jax-policy.js";
import { addRlJaxMimicReferenceResidual } from "../src/simulator/rl-jax-mimic.js";
import { parseMotionCatalog } from "../src/simulator/supermimic.js";
import { policies } from "../src/simulator/config.js";

const root = path.resolve(import.meta.dirname, "../public");
const manifestPath = path.join(root, "policies/origo/tracking/mimic-formal-v1/policy.json");
const binaryPath = path.join(root, "policies/origo/tracking/mimic-formal-v1/policy.bin");
const motionPath = path.join(root, "motions/origo/tracking/roborigo-mimic-val.json.gz");

function maxDifference(actual, expected) {
  return Math.max(...actual.map((value, index) => Math.abs(value - expected[index])));
}

test("formal Mimic browser MLP matches the exported JAX golden", async () => {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const binary = readFileSync(binaryPath);
  assert.equal(manifest.layout, "mimic-v3");
  assert.equal(manifest.inputDim, 846);
  assert.equal(manifest.outputDim, 21);
  assert.equal(binary.length, manifest.byteLength);
  assert.ok(manifest.checkpoint.endsWith("ckpt/0004.npz"));

  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = { location: { href: pathToFileURL(root + path.sep).href } };
  globalThis.fetch = async (url) => new Response(readFileSync(url instanceof URL ? url : new URL(url)), { status: 200 });
  let policy;
  try {
    policy = await RoboRigoPolicy.load(pathToFileURL(manifestPath).href);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
  const observations = Array.isArray(manifest.golden.obs[0]) ? manifest.golden.obs : [manifest.golden.obs];
  const expectedRaws = Array.isArray(manifest.golden.expectedRawPolicy[0]) ? manifest.golden.expectedRawPolicy : [manifest.golden.expectedRawPolicy];
  const expectedActions = Array.isArray(manifest.golden.expectedAction[0]) ? manifest.golden.expectedAction : [manifest.golden.expectedAction];
  let rawDifference = 0;
  let actionDifference = 0;
  observations.forEach((observation, index) => {
    const raw = Array.from(policy.forward(Float32Array.from(observation)));
    rawDifference = Math.max(rawDifference, maxDifference(raw, expectedRaws[index]));
    const action = addRlJaxMimicReferenceResidual(
      raw,
      observation.slice(manifest.proprioDim),
      policies.origoRlJaxMimic.defaultPose,
      policies.origoRlJaxMimic.actionScale,
    );
    actionDifference = Math.max(actionDifference, maxDifference(Array.from(action), expectedActions[index]));
  });
  assert.ok(rawDifference < 2e-5, `raw max difference ${rawDifference}`);
  assert.ok(actionDifference < 2e-5, `action max difference ${actionDifference}`);
});

test("formal Mimic motion package contains all 20 held-out clips", () => {
  const catalog = parseMotionCatalog(gunzipSync(readFileSync(motionPath)).toString("utf8"));
  assert.equal(catalog.robot, "origo");
  assert.equal(catalog.fps, 50);
  assert.equal(catalog.frameSize, 55);
  assert.equal(catalog.clips.length, 20);
  assert.equal(catalog.clips.filter((clip) => clip.pool === "gait").length, 19);
  assert.equal(catalog.clips.filter((clip) => clip.pool === "recovery").length, 1);
  assert.equal(catalog.clips.reduce((sum, clip) => sum + clip.frames, 0), 5311);
});
