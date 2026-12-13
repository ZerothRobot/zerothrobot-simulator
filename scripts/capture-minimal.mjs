import { mkdir, writeFile } from "node:fs/promises";

const ORIGIN = process.env.CAPTURE_URL || "http://127.0.0.1:5173/";
const CDP = process.env.CAPTURE_CDP || "http://127.0.0.1:9222";
const OUT = new URL(process.env.CAPTURE_OUT || "../.screenshots/minimal-final/", import.meta.url);
await mkdir(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const target = await (await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let nextId = 0;
const pending = new Map();
const runtimeErrors = [];
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.method === "Runtime.exceptionThrown") runtimeErrors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || "exception");
  if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") runtimeErrors.push((message.params.args || []).map((arg) => arg.value || arg.description).join(" "));
  if (!message.id) return;
  const handler = pending.get(message.id);
  pending.delete(message.id);
  if (!handler) return;
  if (message.error) handler.reject(new Error(`${message.error.code}: ${message.error.message}`));
  else handler.resolve(message.result);
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
};
await send("Page.enable");
await send("Runtime.enable");

async function capture(name) {
  // 等场景切换 / 复位提示自然消失，最终截图只保留稳定的产品界面。
  await sleep(3600);
  const screenshot = await send("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
  await writeFile(new URL(`${name}.png`, OUT), Buffer.from(screenshot.data, "base64"));
}
async function closeOverlays(compact) {
  await evaluate(`(() => {
    document.querySelector("dialog[open]")?.close();
    document.querySelector("#scene.onboarding-open .guide-close")?.click();
    if (document.querySelector("#moreButton")?.getAttribute("aria-expanded") === "true") document.querySelector("#moreButton").click();
    if (${compact}) {
      if (!document.querySelector("#setupDrawer")?.hidden) document.querySelector("#sheetClose")?.click();
    } else if (!document.querySelector("#dock")?.classList.contains("collapsed")) {
      document.querySelector("#panelToggle")?.click();
    }
  })()`);
  await sleep(180);
}
async function selectScene(preset, compact) {
  await evaluate(`document.querySelector("${compact ? "#setupTabs" : "#panelTabs"} [data-lib='scene']").click()`);
  await sleep(120);
  await evaluate(`document.querySelector("${compact ? "#sheetBody" : "#libScene"} [data-scene-preset='${preset}']").click()`);
  await sleep(500);
  await closeOverlays(compact);
}

const checks = [];
const wantedProfiles = new Set((process.env.CAPTURE_PROFILES || "").split(",").filter(Boolean));
const profiles = [
  { name: "desktop", width: 1920, height: 1080, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
  { name: "landscape", width: 844, height: 390, mobile: true },
].filter((profile) => !wantedProfiles.size || wantedProfiles.has(profile.name));
for (const profile of profiles) {
  await send("Emulation.setDeviceMetricsOverride", { width: profile.width, height: profile.height, deviceScaleFactor: 1, mobile: profile.mobile });
  await send("Emulation.setTouchEmulationEnabled", { enabled: profile.mobile, maxTouchPoints: profile.mobile ? 5 : 1 });
  await send("Page.navigate", { url: ORIGIN });
  await sleep(250);
  await evaluate(`localStorage.setItem("zeroth-simulator-onboarding-v5", "done"); localStorage.setItem("origo-simulator-quality", "full")`);
  await send("Page.reload", { ignoreCache: true });
  await sleep(250);
  const started = Date.now();
  let ready = false;
  while (Date.now() - started < 60000) {
    ready = await evaluate(`Boolean(document.querySelector("#bootScreen")?.classList.contains("reveal") && !document.querySelector("#start")?.disabled)`).catch(() => false);
    if (ready) break;
    await sleep(250);
  }
  if (!ready) throw new Error(`${profile.name}: simulator did not become ready`);
  const compact = await evaluate(`matchMedia("(max-width: 979px)").matches`);
  await selectScene("flat", compact);
  await capture(`${profile.name}-flat`);

  const controls = await evaluate(`(() => {
    const start = document.querySelector("#start");
    const before = start.textContent.trim();
    start.click();
    const after = start.textContent.trim();
    start.click();
    document.querySelector("#reset").click();
    const themeBefore = document.documentElement.dataset.theme;
    document.querySelector("#hudTheme").click();
    const themeToggled = document.documentElement.dataset.theme !== themeBefore;
    document.querySelector("#hudTheme").click();
    const themeRestored = document.documentElement.dataset.theme === themeBefore;
    return {
      theme: document.documentElement.dataset.theme,
      themeToggleWorks: themeToggled && themeRestored && localStorage.getItem("zeroth-sim-theme") === themeBefore,
      startBefore: before,
      startAfter: after,
      startWorks: before !== after,
      robotChoice: ${compact} ? Boolean(document.querySelector("#robotModel")) : document.querySelectorAll("#robotList [data-robot]").length,
      requiredControls: ["hudTheme", "hudLens"].every((id) => document.querySelectorAll("#" + id).length === 1),
      removed: ["hudScreenshot", "hudReset", "challengeHud", "libChallenge", "sceneQuick", "cameraPreset"].filter((id) => document.getElementById(id)),
    };
  })()`);
  checks.push({ profile: profile.name, scene: "flat", ...controls });

  if (profile.name === "desktop") {
    await evaluate(`if (document.documentElement.dataset.theme !== "dark") document.querySelector("#hudTheme").click()`);
    await sleep(120);
    await evaluate(`document.querySelector("#hudLens").click()`);
    await sleep(700);
    await capture("desktop-physics");
    await evaluate(`document.querySelector("#robotList [data-robot='origo']").click()`);
    await sleep(5000);
    await capture("desktop-physics-roborigo");
    checks.push({
      profile: profile.name,
      scene: "physics-roborigo",
      active: await evaluate(`document.querySelector("#robotList [data-robot='origo']").getAttribute("aria-pressed") === "true" && document.querySelector("#hudLens").getAttribute("aria-pressed") === "true"`),
    });
    checks.push({
      profile: profile.name,
      scene: "physics",
      active: await evaluate(`document.querySelector("#hudLens").getAttribute("aria-pressed") === "true" && !document.querySelector("#lensPanel").hidden`),
    });
    await evaluate(`document.querySelector("#hudLens").click(); document.querySelector("#hudTheme").click()`);
    await selectScene("football", compact);
    await capture("desktop-football");
    checks.push({ profile: profile.name, scene: "football", active: await evaluate(`document.querySelector("#libScene [data-scene-preset='football']").classList.contains("active")`) });
    await selectScene("flat", compact);
  }
  if (profile.name === "phone") {
    await evaluate(`document.querySelector("#hudLens").click()`);
    await capture("phone-physics");
    checks.push({ profile: profile.name, scene: "physics", active: await evaluate(`document.querySelector("#hudLens").getAttribute("aria-pressed") === "true" && !document.querySelector("#lensPanel").hidden`) });
    await evaluate(`document.querySelector("#hudLens").click()`);
    await evaluate(`document.querySelector("#setupTabs [data-lib='appearance']").click()`);
    await sleep(180);
    await capture("phone-appearance");
    await closeOverlays(compact);
  }
  await evaluate(`if (document.documentElement.dataset.theme !== "dark") document.querySelector("#hudTheme").click()`);
  await closeOverlays(compact);
  await capture(`${profile.name}-dark-flat`);
}
// 连续地面契约：真实 MJCF 使用无限平面；远点视觉窗口、纹理偏移和阴影目标保持同步。
const ground = await evaluate(`(async () => {
  const { terrainXml } = await import('/src/simulator/physics-xml.js');
  const { terrainState } = await import('/src/simulator/terrain-model.js');
  const previousKind = terrainState.kind;
  let xml;
  try {
    terrainState.kind = 'flat';
    xml = terrainXml('<mujoco><worldbody><geom name="floor" type="box" size="11 9 .08"/></worldbody></mujoco>');
  } finally {
    terrainState.kind = previousKind;
  }
  const physicsDoc = new DOMParser().parseFromString(xml, 'text/xml');
  const physicsGeoms = [...physicsDoc.querySelectorAll('worldbody > geom')];
  const groundGeom = physicsDoc.querySelector('geom[name="simulator_terrain_0"]');
  const { createScene } = await import('/src/simulator/scene.js');
  const mount = document.createElement('div');
  mount.style.cssText = 'position:fixed;left:-10000px;top:0;width:320px;height:240px;overflow:hidden';
  document.body.append(mount);
  const testView = createScene(mount, { aa: false, dpr: 1, shadows: true, pbr: false });
  testView.setStageTheme(false);
  testView.orbit.target.set(40, -25, .38);
  testView.followLight({ x: 40, y: -25, z: 0 });
  const key = testView.scene.children.find((node) => node.isDirectionalLight && node.castShadow);
  const floor = testView.floor;
  const grid = testView.grid;
  const lightMap = floor.material.map;
  const result = {
    infinitePhysicsPlane: groundGeom?.getAttribute('type') === 'plane' && groundGeom?.getAttribute('size') === '0 0 0.01',
    sourceFloorReplaced: !physicsDoc.querySelector('geom[name="floor"]'),
    noInvisibleOuterWalls: physicsGeoms.length === 1,
    farFloorCoverage: Math.abs(40 - floor.position.x) <= 80 && Math.abs(-25 - floor.position.y) <= 80,
    worldLockedTexture: Math.abs(floor.material.map.offset.x - floor.position.x / 2) < 1e-9 && Math.abs(floor.material.map.offset.y - floor.position.y / 2) < 1e-9,
    farGridCoverage: Math.abs(40 - grid.position.x) <= 80 && Math.abs(-25 - grid.position.y) <= 80,
    farShadowCoverage: Math.hypot(key.target.position.x - 40, key.target.position.y + 25) < .02,
    gridHasVisibleColors: [...grid.geometry.attributes.color.array].some((value) => value > .1),
    details: {
      floor: floor.position.toArray(), textureOffset: floor.material.map.offset.toArray(), grid: grid.position.toArray(), shadowTarget: key.target.position.toArray(),
      gridVisible: grid.visible, gridVertices: grid.geometry.attributes.position.count, gridColorSample: [...grid.geometry.attributes.color.array.slice(0, 12)],
    },
  };
  testView.setStageTheme(true);
  result.darkCheckerIndependent = floor.material.map !== lightMap;
  result.darkWorldLockedTexture = Math.abs(floor.material.map.offset.x - floor.position.x / 2) < 1e-9 && Math.abs(floor.material.map.offset.y - floor.position.y / 2) < 1e-9;
  result.darkSpecularControlled = floor.material.specularIntensity > 0 && floor.material.specularIntensity <= .2 && floor.material.roughness >= .6;
  testView.setStageTheme(false);
  result.lightMaterialRestored = floor.material.map === lightMap && floor.material.specularIntensity === 0;
  testView.renderer.dispose();
  mount.remove();
  return result;
})()`);
checks.push({ profile: "ground-contract", ...ground });
await writeFile(new URL("checks.json", OUT), JSON.stringify({ checks, runtimeErrors }, null, 2));
console.log(JSON.stringify({ checks, runtimeErrors }, null, 2));
ws.close();
await fetch(`${CDP}/json/close/${target.id}`).catch(() => {});
