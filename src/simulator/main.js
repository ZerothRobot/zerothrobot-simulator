import loadMujoco from "@mujoco/mujoco";
import * as ort from "onnxruntime-web/wasm";
import ortMjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import * as THREE from "three";

import { createModuleUrl, createWasmUrl, fetchBinary } from "../shared/binary.js";
import { purgeOldAssetCaches } from "../shared/asset-cache.js";
import { readPreference, writePreference } from "../shared/storage.js";
import { vector } from "../shared/mjcf.js";
import { createScene } from "./scene.js";
import { createLongPress } from "./long-press.js";
import { classifySimulatorError } from "./errors.js";
import {
  QUALITY_PREFERENCE_KEY,
  QUALITY_PROFILES,
  createFpsGovernor,
  detectCapabilities,
  isTouchDevice,
  readGlRenderer,
  resolveTier,
} from "./quality.js";
import { createSimulationLifecycle } from "./simulation-lifecycle.js";
import { policiesForRobot } from "./policy-selection.js";
import { BRIDGE_HISTORY_LENGTH, BRIDGE_OBSERVATION_SIZE } from "./bridge.js";
import { M1_EDU_HISTORY_LENGTH, M1_EDU_OBSERVATION_SIZE } from "./m1-edu.js";
import { playSceneGeneration } from "./scene-transition.js";
import { createOnboarding } from "./onboarding.js";
import { assertSimulatorCatalog } from "./catalog-validation.js";
import { createPolicyRuntime } from "./policy-runtime.js";
import { createTelemetry } from "./telemetry.js";
import { terrainXml } from "./physics-xml.js";
import { createUserControls } from "./user-controls.js";
import { APPEARANCE_SKINS, applyAppearance, buildRobot, DEFAULT_APPEARANCE, disposeRobot, robotPackage } from "./robot-assets.js";
import { followRobot } from "./camera-follow.js";
import { motionFrame, parseMotionCatalog } from "./supermimic.js";
import {
  elementBoxes,
  footballBoards,
  FOOTBALL,
  profileBoxes,
  rampFaces,
  rampVertices,
  terrainBoxes,
  terrainState,
} from "./terrain-model.js";
import {
  MUJOCO_TIMESTEP,
  ORIGO_POLICY_PHYSICS_STEPS,
  POLICY_DT,
  POLICY_PHYSICS_STEPS,
  TERRAIN_AREA,
  TERRAIN_SLOT_COUNT,
  policies,
  robots,
} from "./config.js";

// ONNX Runtime 的 WASM 预压缩为 .gz，启动时解压为 Blob URL。
ort.env.wasm.wasmPaths = { mjs: ortMjsUrl };

let activeRobotKey = "origo", activePolicyKey = "origoAmp", selectionBusy = false;

const $ = (id) => document.getElementById(id);
const publicAsset = (path) => `${import.meta.env.BASE_URL}${path.replace(/^\/+/, "")}`;
const engineState = $("engineState");
const onboarding = createOnboarding();
const simulation = {
  running: false,
  elapsed: 0,
  action: new Float32Array(21),
  actionHistory: [],
  command: [0, 0, 0],
  origoHistory: [],
  m1EduHistory: new Float32Array(M1_EDU_HISTORY_LENGTH * M1_EDU_OBSERVATION_SIZE),
  bridgeHistory: new Float32Array(BRIDGE_HISTORY_LENGTH * BRIDGE_OBSERVATION_SIZE),
  supermimicHistory: [],
  referenceFrame: 0,
  firstSuperMimicObservation: [],
  firstSuperMimicGoal: [],
};
let mujoco, model, data, referenceData, policySession, activePolicy, jointAddresses, actuatorAddresses, baseSceneXml, robotVfs, terrainSlotSet;
const policySessionCache = new Map();
let selectionProgressDownloads;
let referenceClip, referenceCatalog, referenceRenderedFrame = -1, referenceGhost;
const referenceBodyNodes = new Map();
const animationRecording = { active: false, frames: [] };
let physicsStepsPerPolicy = POLICY_PHYSICS_STEPS;
let cameraFollowVerticalOffset = 0;
// 旧版本存的是调色板 key（titanium…），与当前皮肤 id 不同：不匹配就回落默认，避免"选中态空白"。
let appearancePreference = readPreference("zeroth-sim-appearance", DEFAULT_APPEARANCE);
// 自定义外观（调色台导出或导入的 JSON）存本地，不参与构建。
function readCustomSkin() {
  try {
    const raw = localStorage.getItem("zeroth-sim-appearance-custom");
    const skin = raw ? JSON.parse(raw) : null;
    return skin && skin.schema === "roborigo-appearance/2" ? skin : null;
  } catch { return null; }
}
let customSkin = readCustomSkin();
if (appearancePreference === "custom" && !customSkin) appearancePreference = DEFAULT_APPEARANCE;
if (appearancePreference !== "custom" && !APPEARANCE_SKINS.some((skin) => skin.id === appearancePreference)) appearancePreference = DEFAULT_APPEARANCE;
// 统一解析：皮肤 id 或自定义外观对象。
function currentAppearance() {
  return appearancePreference === "custom" && customSkin ? customSkin : appearancePreference;
}
let actualPolicyDt = POLICY_DT;
let odometer = 0, odometerX = null, odometerY = null;


function setStatus(text, kind = "") {
  engineState.textContent = text;
  engineState.className = `pill ${kind}`;
}

function setNotice(text, error = false) {
  if (error) console.warn(text);
  const toast = $("toast");
  if (!toast) return;
  toast.textContent = text;
  toast.classList.toggle("error", error);
  toast.hidden = false;
  clearTimeout(setNotice.timer);
  setNotice.timer = window.setTimeout(() => {
    toast.hidden = true;
  }, error ? 6000 : 4000);
}

function setBootStage(text) {
  $("bootStage").textContent = text;
  $("bootProgress").classList.add("indeterminate");
  $("bootPercent").textContent = "等待资源";
}

function updateBootProgress({ loaded, total }) {
  const progress = total ? Math.min(100, Math.round(loaded / total * 100)) : null;
  const bar = $("bootProgress");
  bar.classList.toggle("indeterminate", progress === null);
  if (progress !== null) {
    bar.style.width = `${progress}%`;
    bar.parentElement.setAttribute("aria-valuenow", progress);
  } else bar.parentElement.removeAttribute("aria-valuenow");
  $("bootPercent").textContent = total
    ? `${progress}% · ${formatBytes(loaded)} / ${formatBytes(total)}`
    : `${formatBytes(loaded)} · 总量未知`;
}

function formatBytes(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

function showSelectionProgress(title) {
  selectionProgressDownloads = new Map();
  $("selectionLoaderTitle").textContent = title;
  $("selectionLoaderStage").textContent = "正在准备资源";
  $("selectionLoaderPercent").textContent = "准备中";
  const bar = $("selectionLoaderProgress");
  bar.classList.add("indeterminate");
  bar.style.width = "35%";
  bar.parentElement.removeAttribute("aria-valuenow");
  $("selectionLoader").hidden = false;
}

function setSelectionProgressStage(text) {
  $("selectionLoaderStage").textContent = text;
  $("selectionLoaderPercent").textContent = "处理中";
  const bar = $("selectionLoaderProgress");
  bar.classList.add("indeterminate");
  bar.style.width = "35%";
  bar.parentElement.removeAttribute("aria-valuenow");
}

function updateSelectionDownload(key, { loaded, total }) {
  selectionProgressDownloads?.set(key, { loaded, total });
  const entries = [...(selectionProgressDownloads?.values() || [])];
  const loadedBytes = entries.reduce((sum, item) => sum + item.loaded, 0);
  const knownTotal = entries.every((item) => item.total) ? entries.reduce((sum, item) => sum + item.total, 0) : null;
  const progress = knownTotal ? Math.min(100, Math.round(loadedBytes / knownTotal * 100)) : null;
  const bar = $("selectionLoaderProgress");
  bar.classList.toggle("indeterminate", progress === null);
  if (progress !== null) {
    bar.style.width = `${progress}%`;
    bar.parentElement.setAttribute("aria-valuenow", progress);
    $("selectionLoaderPercent").textContent = `${progress}% · ${formatBytes(loadedBytes)} / ${formatBytes(knownTotal)}`;
  } else {
    bar.parentElement.removeAttribute("aria-valuenow");
    $("selectionLoaderPercent").textContent = `${formatBytes(loadedBytes)} · 总量未知`;
  }
  $("selectionLoaderStage").textContent = "正在下载机器人与策略资源";
}

function finishSelectionProgress() {
  const bar = $("selectionLoaderProgress");
  bar.classList.remove("indeterminate");
  bar.style.width = "100%";
  bar.parentElement.setAttribute("aria-valuenow", 100);
  $("selectionLoaderPercent").textContent = "100%";
  $("selectionLoaderStage").textContent = "切换完成";
  window.setTimeout(() => { $("selectionLoader").hidden = true; }, 350);
  selectionProgressDownloads = null;
}

function hideSelectionProgress() {
  $("selectionLoader").hidden = true;
  selectionProgressDownloads = null;
}

async function revealScene() {
  const boot = $("bootScreen");
  boot.classList.add("generating");
  await playSceneGeneration($("sceneGeneration"));
  boot.classList.add("reveal");
  onboarding.startIfFirstVisit();
}

function showFatalError(error) {
  console.error(error);
  const boot = $("bootScreen");
  if (boot) {
    boot.classList.remove("reveal");
    boot.classList.remove("generating");
    boot.innerHTML = `<div class="boot-terminal"><div class="boot-titlebar" aria-hidden="true"><span class="boot-window-controls"><i></i><i></i><i></i></span><span class="boot-window-title">Simulator — zsh</span></div><div class="boot-terminal-body"><div class="boot-mark">ZEROTH ROBOT / SIMULATOR</div><strong>仿真器无法启动</strong><span id="bootError" class="boot-error-message"></span><span id="bootErrorHint"></span><button class="boot-retry" type="button" data-retry>重新加载</button></div></div>`;
    boot.querySelector("#bootError").textContent = String(error?.message || error);
    boot.querySelector("#bootErrorHint").textContent = classifySimulatorError(error).hint;
    boot.querySelector("[data-retry]").addEventListener("click", () => location.reload());
  }
  setStatus("仿真器无法启动", "error");
}

const TIER_LABELS = { full: "完整", balanced: "均衡", light: "轻量" };
const TIER_RANK = { light: 0, balanced: 1, full: 2 };

function probeGlRenderer() {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (!gl) return "";
    const renderer = readGlRenderer(gl);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return renderer;
  } catch {
    return "";
  }
}

let lastInput = null;
let qualityPreference = readPreference(QUALITY_PREFERENCE_KEY, "auto");
if (!["auto", "full", "balanced", "light"].includes(qualityPreference)) qualityPreference = "auto";
const detectCaps = () => detectCapabilities({ matchMedia: (query) => matchMedia(query), navigator, window, glRenderer: probeGlRenderer() });
let caps = detectCaps();
let autoTier = resolveTier(caps, "auto", lastInput);
let sessionFloor = autoTier;
const effectiveTier = () => {
  if (qualityPreference !== "auto") return qualityPreference;
  return TIER_RANK[autoTier] < TIER_RANK[sessionFloor] ? autoTier : sessionFloor;
};

const view = (() => {
  try {
    return createScene($("trackerViewport"), QUALITY_PROFILES[effectiveTier()]);
  } catch (error) {
    showFatalError(error);
    throw error;
  }
})();

function updateQualityBadge() {
  const tier = effectiveTier();
  // 画质只由下拉框表达，不再重复显示徽章。
  $("qualitySelect").value = qualityPreference;
  document.body.dataset.tier = tier;
  document.body.dataset.touch = String(isTouchDevice(caps, lastInput));
}

function applyEffectiveQuality() {
  view.applyQuality(QUALITY_PROFILES[effectiveTier()]);
  updateQualityBadge();
}

const fpsGovernor = createFpsGovernor({
  onDowngrade: (next, fps) => {
    sessionFloor = next;
    applyEffectiveQuality();
    setNotice(`检测到帧率较低（约 ${Math.round(fps)} fps），本次会话已切换到「${TIER_LABELS[next]}」画质；可在顶栏手动改回。`);
  },
});

$("qualitySelect").onchange = () => {
  qualityPreference = $("qualitySelect").value;
  writePreference(QUALITY_PREFERENCE_KEY, qualityPreference);
  if (qualityPreference === "auto") sessionFloor = autoTier;
  applyEffectiveQuality();
  setNotice(qualityPreference === "auto"
    ? `画质改为自动，当前「${TIER_LABELS[effectiveTier()]}」。`
    : `画质已固定为「${TIER_LABELS[qualityPreference]}」。`);
};

// 混合形态设备按最后一次输入重新判定；只影响自动档。
function trackInputType(event) {
  const next = event.type === "keydown" ? "keyboard" : event.pointerType;
  if (!next || next === lastInput) return;
  lastInput = next;
  caps = detectCaps();
  autoTier = resolveTier(caps, "auto", lastInput);
  if (TIER_RANK[sessionFloor] > TIER_RANK[autoTier]) sessionFloor = autoTier;
  applyEffectiveQuality();
}
document.addEventListener("pointerdown", trackInputType, { capture: true, passive: true });
document.addEventListener("keydown", trackInputType, { capture: true });
updateQualityBadge();
void purgeOldAssetCaches();

view.renderer.domElement.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  setStatus("渲染上下文已丢失，请刷新页面", "error");
  setNotice("WebGL 上下文已丢失（常因显存不足或驱动重置）。请刷新页面；若反复出现，把画质设为「轻量」。 (WebGL context lost. Reload; set quality to Light if it recurs.)", true);
});
const terrainVisual = new THREE.Group();
terrainVisual.name = "simulator-terrain";
view.scene.add(terrainVisual);
// 动态 props（足球）节点：随物理每帧同步，地形重建时清空。
const propNodes = new Map();
const robot = new THREE.Group();
view.scene.add(robot);
const bodyNodes = new Map();
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const dragPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const dragArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 0, 0x1b888f, .13, .07);
dragArrow.visible = false;
view.scene.add(dragArrow);
const walkTargetMarker = new THREE.Group();
// 目标指示常被障碍物/坡道挡住，关掉深度测试并提高渲染顺序，始终画在最上层。
const walkTargetRing = new THREE.Mesh(
  new THREE.RingGeometry(.17, .205, 40),
  new THREE.MeshBasicMaterial({ color: 0x1499ac, transparent: true, opacity: .9, side: THREE.DoubleSide, depthWrite: false, depthTest: false }),
);
const walkTargetCenter = new THREE.Mesh(
  new THREE.CircleGeometry(.035, 24),
  new THREE.MeshBasicMaterial({ color: 0x6ad5e1, transparent: true, opacity: .96, depthWrite: false, depthTest: false }),
);
walkTargetRing.position.z = .008;
walkTargetCenter.position.z = .009;
walkTargetRing.renderOrder = 20;
walkTargetCenter.renderOrder = 21;
walkTargetMarker.add(walkTargetRing, walkTargetCenter);
walkTargetMarker.visible = false;
view.scene.add(walkTargetMarker);

assertSimulatorCatalog(robots, policies);
const getRuntimeContext = () => ({
  model, data, policySession, activePolicy, simulation, jointAddresses, actuatorAddresses,
  referenceClip, terrainSlotSet, selectionBusy,
});
const policyRuntime = createPolicyRuntime({ ort, THREE, getContext: getRuntimeContext });
const telemetry = createTelemetry({ $, getContext: getRuntimeContext });
const userControls = createUserControls({
  $, THREE, terrainState, TERRAIN_AREA, getContext: getRuntimeContext,
  setNotice, startSimulation, updatePointer, raycaster, view, robot, walkTargetMarker, terrainVisual,
});
let robotDrag = null;

// 启动阶段只取 MuJoCo：物理模型与渲染网格是"能看见机器人"的前提。
// ORT 与策略推迟到场景出现之后，让用户先看到机器人、先能转视角，
// 而不是盯着进度条等两份 WASM 一起落地。
async function initializeMujoco() {
  const mujocoUrl = await createWasmUrl(publicAsset("wasm/mujoco.wasm"), updateBootProgress);
  mujoco = await loadMujoco({ locateFile: (file) => (file === "mujoco.wasm" ? mujocoUrl : file) });
  // WASM 已编译进模块，Blob URL 与其字节副本可以释放。
  URL.revokeObjectURL(mujocoUrl);
}

let ortRuntimePromise = null;
function loadOrtRuntime() {
  if (ortRuntimePromise) return ortRuntimePromise;
  ortRuntimePromise = (async () => {
    setStatus("正在准备策略运行时…");
    const ortUrl = await createWasmUrl(publicAsset("wasm/ort-wasm-simd-threaded.wasm"));
    ort.env.wasm.wasmPaths = { mjs: await createModuleUrl(ortMjsUrl), wasm: ortUrl };
    setStatus("策略运行时已就绪");
  })();
  ortRuntimePromise.catch(() => { ortRuntimePromise = null; });
  return ortRuntimePromise;
}

// 场景阶段的占位策略：只有姿态与增益，没有推理。
// 让 reset()、telemetry、地形编辑这些共用代码在没有策略时也能正常工作。
function holdProfile(robotKey) {
  const base = policies[robots[robotKey].defaultPolicy];
  return {
    mode: "hold",
    taskLabel: "待机",
    name: "保持姿态",
    note: "场景已就绪，策略仍在后台加载。",
    defaultPose: base.defaultPose,
    actionScale: new Array(base.defaultPose.length).fill(0),
    kp: base.kp,
    kd: base.kd,
    effort: base.effort,
    inputSize: 0,
    goalSize: 0,
    commandRanges: { vx: [0, 0], vy: [0, 0], yaw: [0, 0] },
    commandDefaults: [0, 0, 0],
  };
}

// 只加载机器人与场景（不含策略），这是"场景可见"里程碑的最短路径。
async function loadRobotOnly(robotKey) {
  const config = robots[robotKey];
  const robotAsset = await robotPackage(robotKey, (progress) => updateBootProgress(progress));
  setBootStage("$ 正在构建物理模型与渲染网格");
  const visual = buildRobot(robotAsset);
  const vfs = new mujoco.MjVFS();
  for (const mesh of robotAsset.meshes) vfs.addBuffer(mesh.file, new Uint8Array(mesh.bytes));
  createMujocoModel(terrainXml(robotAsset.physicsXml), terrainBoxes().length, vfs, config);
  robotVfs?.delete?.();
  robotVfs = vfs;
  baseSceneXml = robotAsset.physicsXml;
  disposeRobot(robot);
  robot.add(visual.group);
  applyAppearance(robot, currentAppearance());
  bodyNodes.clear();
  visual.nodes.forEach((node, name) => bodyNodes.set(name, node));
  activeRobotKey = robotKey;
  activePolicy = holdProfile(robotKey);
  policySession = null;
  simulation.action = new Float32Array(config.jointNames.length);
  view.camera.position.fromArray(config.camera);
  view.orbit.target.set(0, 0, config.target);
  setComparisonMode(false);
  $("policy").title = "策略正在后台加载…";
  reset();
  cameraFollowVerticalOffset = view.orbit.target.z - bodyNodes.get("base_link").position.z;
  renderTerrain();
  // 首次加载不经过 loadSelection，下拉框要在这里同步，否则会显示成别的机器人。
  $("robotModel").value = robotKey;
  $("robotModel").title = config.name;
  populatePolicies(robotKey, activePolicyKey);
  $("trackerViewport").setAttribute("aria-label", `${config.name} MuJoCo 策略仿真画面`);
}

function createMujocoModel(xml, terrainCount, vfs = robotVfs, config = robots[activeRobotKey]) {
  const nextModel = mujoco.MjModel.from_xml_string(xml, vfs);
  let nextData;
  try {
    nextData = new mujoco.MjData(nextModel);
    const expectedTimestep = config === robots.origo ? 0.005 : MUJOCO_TIMESTEP;
    const expectedPhysicsSteps = config === robots.origo ? ORIGO_POLICY_PHYSICS_STEPS : POLICY_PHYSICS_STEPS;
    const expectedPolicyDt = expectedTimestep * expectedPhysicsSteps;
    const ratio = expectedPolicyDt / nextModel.opt.timestep;
    if (Math.abs(nextModel.opt.timestep - expectedTimestep) > 1e-9 || !Number.isInteger(ratio) || ratio !== expectedPhysicsSteps) {
      throw new Error(`MuJoCo timestep 必须为 ${expectedTimestep}s，策略周期必须由 ${expectedPhysicsSteps} 个物理步组成。`);
    }
    const joints = config.jointNames.map((name) => ({ qpos: nextModel.jnt(name).qposadr, dof: nextModel.jnt(name).dofadr }));
    const actuators = config.actuatorNames.map((name) => nextModel.actuator(name).id);
    const slots = Array.from({ length: terrainCount }, (_, i) => nextModel.geom(`simulator_terrain_${i}`).id);
    referenceData?.delete?.(); referenceData = null;
    data?.delete?.();
    model?.delete?.();
    model = nextModel; data = nextData;
    jointAddresses = joints; actuatorAddresses = actuators;
    terrainSlotSet = new Set(slots);
    physicsStepsPerPolicy = ratio;
    actualPolicyDt = ratio * model.opt.timestep;
  } catch (error) {
    nextData?.delete?.(); nextModel.delete(); throw error;
  }
}

async function prepareSuperMimicAssets(policy, asset) {
  if (!referenceCatalog) {
    const bytes = await fetchBinary(publicAsset(policy.motionFile));
    referenceCatalog = parseMotionCatalog(new TextDecoder().decode(bytes));
  }
  if (referenceGhost) {
    view.scene.remove(referenceGhost);
    disposeRobot(referenceGhost);
    referenceBodyNodes.clear();
  }
  const visual = buildRobot(asset);
  visual.group.name = "supermimic-reference-ghost";
  visual.group.traverse((node) => {
    if (!node.isMesh) return;
    node.material = node.material.clone();
    node.material.color.set(0x55bfff);
    node.material.emissive?.set(0x087ac7);
    node.material.emissiveIntensity = .7;
    node.material.transparent = true;
    node.material.opacity = .31;
    node.material.depthWrite = false;
    node.material.roughness = .3;
  });
  referenceGhost = visual.group;
  view.scene.add(referenceGhost);
  visual.nodes.forEach((node, name) => referenceBodyNodes.set(name, node));
  referenceData?.delete?.();
  referenceData = new mujoco.MjData(model);
  referenceRenderedFrame = -1;
  $("motionClip").replaceChildren(...referenceCatalog.clips.map((clip) => new Option(`${clip.title} · ${(clip.frames / referenceCatalog.fps).toFixed(0)} s`, clip.id)));
  syncMotionChips();
}

// 跟踪策略的动作片段 chips（借鉴 BE UNLIMITED 的短/长动作 pill）。
function syncMotionChips() {
  const wrap = $("motionChips");
  wrap.textContent = "";
  if (!referenceCatalog?.clips?.length) { wrap.hidden = true; return; }
  for (const clip of referenceCatalog.clips) {
    const chip = document.createElement("button");
    chip.textContent = clip.title;
    chip.classList.toggle("active", clip.id === $("motionClip").value);
    chip.onclick = () => { $("motionClip").value = clip.id; $("motionClip").dispatchEvent(new Event("change", { bubbles: true })); };
    wrap.append(chip);
  }
  // 片段只属于当前跟踪策略：切回速度策略后必须收起，否则会一直挂在左上角不消失。
  wrap.hidden = wrap.childElementCount === 0 || $("scene").classList.contains("comparison-active") === false;
}

function setComparisonMode(enabled) {
  $("scene").classList.toggle("comparison-active", enabled);
  $("motionClip").hidden = !enabled;
  if ($("motionChips")) $("motionChips").hidden = !enabled;
  $("motionHud").hidden = !enabled;
  if (enabled) {
    $("cmdPanel").hidden = true;
    userControls.controllerState.keyboardKeys.clear();
    userControls.resetJoysticks();
  } else {
    layoutLibs();
  }
}

function clearTerrainVisual() {
  terrainVisual.traverse((node) => {
    if (node.isMesh) {
      node.geometry.dispose();
      node.material.dispose();
    }
  });
  terrainVisual.clear();
}

function addVisualBox(definition, accent = 0x7f9bb0) {
  let geometry;
  if (definition.type === "ramp") {
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(rampVertices(definition), 3));
    geometry.setIndex(rampFaces);
    geometry = geometry.toNonIndexed();
    geometry.computeVertexNormals();
  } else geometry = new THREE.BoxGeometry(definition.sx * 2, definition.sy * 2, definition.sz * 2);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: accent, roughness: .76, metalness: .03 }));
  mesh.position.set(definition.x, definition.y, definition.z);
  mesh.rotation.z = definition.yaw || 0;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  terrainVisual.add(mesh);
}

function renderTerrain() {
  clearTerrainVisual();
  propNodes.clear();
  view.grid.visible = terrainState.kind !== "football";
  if (terrainState.kind === "football") {
    renderFootball();
    return;
  }
  view.floor.material.color.set(terrainState.kind === "flat" ? 0xe4e9e0 : 0xdfe6dc);
  for (const definition of profileBoxes()) addVisualBox(definition, 0xb0bcb2);
  for (const element of terrainState.elements) for (const definition of elementBoxes(element)) addVisualBox(definition, 0x8fb9bd);
}

// 足球场：草皮地面 + 白色标线/球门（纯视觉）+ 广告板 + 动态足球。
function renderFootball() {
  const { length, width, line, circleR, goalW, goalH, ballR } = FOOTBALL;
  view.floor.material.color.set(0x4a7c46);
  const paint = (x, y, sx, sy) => addVisualBox({ type: "box", x, y, z: 0.004, sx, sy, sz: 0.002, yaw: 0 }, 0xf2f4f3);
  const hl = length / 2, hw = width / 2, t = line / 2;
  paint(0, hw, hl, t); paint(0, -hw, hl, t);
  paint(hl, 0, t, hw); paint(-hl, 0, t, hw);
  paint(0, 0, t, hw);
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(circleR - t, circleR + t, 48),
    new THREE.MeshStandardMaterial({ color: 0xf2f4f3, roughness: .8 }),
  );
  ring.position.z = 0.004;
  terrainVisual.add(ring);
  for (const side of [1, -1]) {
    const post = line;
    for (const y of [goalW / 2, -goalW / 2]) {
      addVisualBox({ type: "box", x: side * hl, y, z: goalH / 2, sx: post / 2, sy: post / 2, sz: goalH / 2, yaw: 0 }, 0xf2f4f3);
    }
    addVisualBox({ type: "box", x: side * hl, y: 0, z: goalH + post / 2, sx: post / 2, sy: goalW / 2 + post / 2, sz: post / 2, yaw: 0 }, 0xf2f4f3);
  }
  for (const board of footballBoards()) addVisualBox(board, 0xd8dde2);
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(ballR, 24, 16),
    new THREE.MeshStandardMaterial({ color: 0xf5f5f5, roughness: .5 }),
  );
  ball.castShadow = true;
  terrainVisual.add(ball);
  propNodes.set("soccer_ball", ball);
}

async function applyTerrain() {
  if (!mujoco || !baseSceneXml || selectionBusy) return;
  const resume = simulation.running;
  let applied = false;
  setSelectionBusy(true);
  await stopSimulation();
  simulation.running = false;
  $("start").textContent = "开始";
  const definitions = terrainBoxes();
  setStatus("正在同步地形碰撞…");
  setNotice("正在同步地形碰撞…");
  try {
    if (definitions.length > TERRAIN_SLOT_COUNT) throw new Error(`地形最多支持 ${TERRAIN_SLOT_COUNT} 个碰撞组件。`);
    // 碰撞拓扑属于 MuJoCo 宽相检查的一部分；只编译当前地形，
    // 机器人网格资产继续保留在内存中。
    await new Promise((resolve) => setTimeout(resolve, 0));
    createMujocoModel(terrainXml(baseSceneXml), definitions.length);
    if (activePolicy?.mode === "supermimic") referenceData = new mujoco.MjData(model);
    renderTerrain();
    reset();
    setStatus("浏览器物理引擎已就绪", "ready");
    setNotice(`已应用${terrainState.kind === "flat" && terrainState.elements.length === 0 ? "平地" : "自定义"}地形；物理碰撞已同步。`);
    syncScenePresets();
    applied = true;
  } finally {
    setSelectionBusy(false);
    if (resume && applied) startSimulation();
  }
}

function setSelectionBusy(busy) {
  selectionBusy = busy;
  for (const id of ["robotModel", "policy", "motionClip", "start", "reset"]) $(id).disabled = busy;
}

async function stopSimulation(options) {
  await simulationLifecycle.stop(options);
}

function populatePolicies(robotKey, selected) {
  $("policy").replaceChildren(...policiesForRobot(policies, robotKey)
    .map(([key, policy]) => new Option(`${policy.taskLabel} · ${policy.name}`, key, false, key === selected)));
}

async function loadSelection(robotKey, policyKey = robots[robotKey].defaultPolicy, { quiet = false } = {}) {
  if (selectionBusy) return;
  const wasRunning = simulation.running;
  setSelectionBusy(true);
  if (!quiet) showSelectionProgress(`正在切换至 ${robots[robotKey].name}`);
  await stopSimulation();
  const nextPolicy = policies[policyKey];
  let session, visual, vfs, robotAsset;
  try {
    if (!nextPolicy || nextPolicy.robot !== robotKey) throw new Error("机器人与策略不匹配");
    if (!model) setBootStage(`$ 正在加载 ${robots[robotKey].name} 与策略资源`);
    if (!quiet) setSelectionProgressStage("正在并行获取机器人与策略资源");
    setStatus(`正在加载 ${robots[robotKey].name}…`);
    const changeRobot = !model || robotKey !== activeRobotKey;
    const cachedSession = policySessionCache.get(policyKey);
    const robotTask = changeRobot ? robotPackage(robotKey, (progress, file) => updateSelectionDownload(`robot:${robotKey}:${file}`, progress)) : Promise.resolve(null);
    // 策略权重与 ORT 的 WASM 互不依赖，并行取；只在建会话前才需要两者都到齐。
    const bytesTask = cachedSession ? null : fetchBinary(publicAsset(nextPolicy.file), (progress) => updateSelectionDownload(`policy:${policyKey}`, progress));
    const sessionTask = cachedSession || (async () => {
      const [modelBytes] = await Promise.all([bytesTask, loadOrtRuntime()]);
      return ort.InferenceSession.create(new Uint8Array(modelBytes), { executionProviders: ["wasm"] });
    })();
    if (!policySessionCache.has(policyKey)) {
      policySessionCache.set(policyKey, sessionTask);
      sessionTask.catch(() => policySessionCache.delete(policyKey));
    }
    [session, robotAsset] = await Promise.all([sessionTask, robotTask]);
    if (cachedSession) setSelectionProgressStage("策略会话已缓存，正在应用配置");
    const outputShape = session.outputMetadata[0].shape;
    if (import.meta.env.DEV) window.__origoPolicyMetadata = { input: session.inputMetadata, output: session.outputMetadata, policyKey };
    if (nextPolicy.mode === "supermimic") {
      const historyInput = session.inputMetadata.find((input) => input.shape.at(-2) === nextPolicy.historyLength && input.shape.at(-1) === nextPolicy.inputSize);
      const goalInput = session.inputMetadata.find((input) => input !== historyInput && input.shape.at(-1) === nextPolicy.goalSize);
      if (!historyInput || !goalInput || outputShape.at(-1) !== robots[robotKey].jointNames.length) {
        throw new Error("SuperMimic 策略输入输出维度与机器人配置不匹配");
      }
      nextPolicy.historyInputName = historyInput.name;
      nextPolicy.goalInputName = goalInput.name;
    } else if (nextPolicy.mode === "bridge") {
      const historyInput = session.inputMetadata.find((input) => input.shape.at(-1) === nextPolicy.inputSize * nextPolicy.historyLength);
      const goalInput = session.inputMetadata.find((input) => input !== historyInput && input.shape.at(-1) === nextPolicy.goalSize);
      if (!historyInput || !goalInput || outputShape.at(-1) !== robots[robotKey].jointNames.length) {
        throw new Error("Bridge 策略输入输出维度与机器人配置不匹配");
      }
      nextPolicy.historyInputName = historyInput.name;
      nextPolicy.goalInputName = goalInput.name;
    } else {
      const inputShape = session.inputMetadata[0].shape;
      if (inputShape.at(-1) !== nextPolicy.inputSize || outputShape.at(-1) !== robots[robotKey].jointNames.length) {
        throw new Error("策略输入输出维度与机器人配置不匹配");
      }
    }
    if (changeRobot) {
      setSelectionProgressStage("正在解析机器人网格并构建物理模型");
      visual = buildRobot(robotAsset);
      vfs = new mujoco.MjVFS();
      for (const mesh of robotAsset.meshes) vfs.addBuffer(mesh.file, new Uint8Array(mesh.bytes));
      // 交给 MuJoCo 的是剔除纯视觉网格后的 MJCF；渲染网格走 meshes.bin。
      createMujocoModel(terrainXml(robotAsset.physicsXml), terrainBoxes().length, vfs, robots[robotKey]);
      robotVfs?.delete?.(); robotVfs = vfs; vfs = null;
      baseSceneXml = robotAsset.physicsXml;
      // 物理模型已切换；即使后续策略步骤失败，降级姿态也要对应新机器人。
      activeRobotKey = robotKey;
      disposeRobot(robot);
      robot.add(visual.group);
      applyAppearance(robot, currentAppearance());
      bodyNodes.clear();
      visual.nodes.forEach((node, name) => bodyNodes.set(name, node));
      visual = null;
      view.camera.position.fromArray(robots[robotKey].camera);
      view.orbit.target.set(0, 0, robots[robotKey].target);
    }
    if (nextPolicy.mode === "supermimic") {
      setSelectionProgressStage("正在准备动作跟踪资源");
      await prepareSuperMimicAssets(nextPolicy, robotAsset || await robotPackage(robotKey));
    }
    policySession = session; session = null;
    activeRobotKey = robotKey; activePolicyKey = policyKey; activePolicy = nextPolicy;
    simulation.action = new Float32Array(robots[robotKey].jointNames.length);
    userControls.controllerState.keyboardKeys.clear(); userControls.resetJoysticks(); simulation.command.fill(0);
    userControls.configureCommandControls(); userControls.recomputeCommand();
    setComparisonMode(nextPolicy.mode === "supermimic");
    if (nextPolicy.mode === "supermimic") {
      $("motionClip").value = referenceClip?.id && referenceCatalog.clips.some((clip) => clip.id === referenceClip.id) ? referenceClip.id : referenceCatalog.clips[0].id;
      referenceClip = referenceCatalog.clips.find((clip) => clip.id === $("motionClip").value);
    } else { referenceClip = null; if (referenceGhost) referenceGhost.visible = false; }
    $("policy").title = `${activePolicy.name} — ${activePolicy.note}`;
    $("robotModel").title = robots[robotKey].name;
    $("trackerViewport").setAttribute("aria-label", `${robots[robotKey].name} MuJoCo 策略仿真画面`);
    $("actionValues").setAttribute("aria-label", `当前 ${simulation.action.length} 维动作输出`);
    reset();
    cameraFollowVerticalOffset = view.orbit.target.z - bodyNodes.get("base_link").position.z;
    renderTerrain(); telemetry.drawActionChart();
    setStatus("浏览器物理引擎已就绪", "ready");
    if (!quiet) finishSelectionProgress();
  } catch (error) {
    if (session && !policySessionCache.has(policyKey)) await session.release();
    if (!quiet) hideSelectionProgress();
    if (visual) disposeRobot(visual.group);
    vfs?.delete?.();
    if (model && !policySession) {
      // 场景仍可用：回退保持姿态而不是整页报错，重新选择策略即可重试。
      activePolicyKey = policyKey;
      activePolicy = holdProfile(activeRobotKey);
      simulation.action = new Float32Array(jointAddresses.length);
      userControls.controllerState.keyboardKeys.clear(); userControls.resetJoysticks(); simulation.command.fill(0);
      userControls.configureCommandControls(); userControls.recomputeCommand();
      setComparisonMode(false);
      referenceClip = null; if (referenceGhost) referenceGhost.visible = false;
      reset();
      setStatus("策略加载失败 · 已保持待机姿态", "error");
      setNotice(classifySimulatorError(error).hint, true);
      return;
    }
    setStatus(`加载失败：${error.message || error}`, "error");
    throw error;
  } finally {
    $("robotModel").value = activeRobotKey;
    populatePolicies(activeRobotKey, activePolicyKey);
    setSelectionBusy(false);
    $("start").disabled = $("reset").disabled = !policySession;
    $("recordMotion").disabled = !policySession;
    $("exportMotion").disabled = animationRecording.frames.length === 0;
    // 默认即运行：首屏策略就绪后直接开始；切换前在运行则恢复运行。
    if (policySession && (quiet || wasRunning)) startSimulation();
  }
}

function reset() {
  userControls.clearWalkTarget();
  if (!model || !data || !activePolicy) return;
  mujoco.mj_resetData(model, data);
  simulation.referenceFrame = 0;
  if (activePolicy.mode === "supermimic" && referenceClip) {
    const frame = motionFrame(referenceClip, simulation.referenceFrame);
    data.qpos.set(frame.subarray(0, 7), 0);
    data.qvel.fill(0);
    data.qvel.set(frame.subarray(7, 10), 0);
    const rootRotation = new THREE.Quaternion(frame[4], frame[5], frame[6], frame[3]).invert();
    const localAngular = new THREE.Vector3(frame[10], frame[11], frame[12]).applyQuaternion(rootRotation);
    data.qvel.set(localAngular.toArray(), 3);
    jointAddresses.forEach((address, index) => {
      data.qpos[address.qpos] = frame[13 + index];
      data.qvel[address.dof] = frame[34 + index];
    });
  } else {
    data.qpos[0] = 0;
    data.qpos[1] = 0;
    data.qpos[2] = robots[activeRobotKey].height;
    data.qpos[3] = 1;
    data.qpos[4] = data.qpos[5] = data.qpos[6] = 0;
    activePolicy.defaultPose.forEach((value, index) => { data.qpos[jointAddresses[index].qpos] = value; });
    data.qvel.fill(0);
  }
  data.ctrl.fill(0);
  simulation.command.fill(0);
  simulation.action.fill(0);
  simulation.actionHistory = [];
  simulation.origoHistory = [];
  simulation.m1EduHistory.fill(0);
  simulation.bridgeHistory.fill(0);
  simulation.supermimicHistory = [];
  simulation.firstSuperMimicObservation = [];
  simulation.firstSuperMimicGoal = [];
  policyRuntime.reset();
  robotDrag = null;
  dragArrow.visible = false;
  view.orbit.enabled = true;
  simulation.elapsed = 0;
  odometer = 0; odometerX = null; odometerY = null;
  simulationLifecycle.rebase();
  mujoco.mj_forward(model, data);
  updateRobot();
  if (activePolicy.mode === "supermimic") updateReferenceScene(true);
}

const bodyTransformScratch = new THREE.Matrix4();
function updateRobotFromData(targetData, nodes) {
  if (!model || !targetData) return;
  for (const [name, node] of nodes) {
    // body id 在模型重建前不变，缓存后避免每帧按名字查 embind 表。
    const id = node.userData.bodyId ?? (node.userData.bodyId = model.body(name).id);
    node.position.fromArray(targetData.xpos, id * 3);
    const matrix = targetData.xmat;
    const offset = id * 9;
    node.quaternion.setFromRotationMatrix(bodyTransformScratch.set(
      matrix[offset], matrix[offset + 1], matrix[offset + 2], 0,
      matrix[offset + 3], matrix[offset + 4], matrix[offset + 5], 0,
      matrix[offset + 6], matrix[offset + 7], matrix[offset + 8], 0,
      0, 0, 0, 1,
    ));
  }
}

function updateRobot() {
  updateRobotFromData(data, bodyNodes);
  updateRobotFromData(data, propNodes);
}

function updateReferenceScene(force = false) {
  if (activePolicy?.mode !== "supermimic" || !referenceClip || !referenceData || !referenceGhost) {
    if (referenceGhost) referenceGhost.visible = false;
    return;
  }
  if (force || referenceRenderedFrame !== simulation.referenceFrame) {
    const frame = motionFrame(referenceClip, simulation.referenceFrame);
    referenceData.qpos.set(frame.subarray(0, 7), 0);
    referenceData.qvel.fill(0);
    referenceData.qvel.set(frame.subarray(7, 10), 0);
    const rotation = new THREE.Quaternion(frame[4], frame[5], frame[6], frame[3]).invert();
    referenceData.qvel.set(new THREE.Vector3(frame[10], frame[11], frame[12]).applyQuaternion(rotation).toArray(), 3);
    jointAddresses.forEach((address, index) => {
      referenceData.qpos[address.qpos] = frame[13 + index];
      referenceData.qvel[address.dof] = frame[34 + index];
    });
    mujoco.mj_forward(model, referenceData);
    updateRobotFromData(referenceData, referenceBodyNodes);
    referenceRenderedFrame = simulation.referenceFrame;
  }
  const seconds = (simulation.referenceFrame / referenceCatalog.fps).toFixed(2);
  $("motionClock").textContent = `${seconds} s`;
  $("motionName").textContent = referenceClip.title;
}

function captureAnimationFrame() {
  if (animationRecording.frames.length >= 30000) {
    animationRecording.active = false;
    $("recordMotion").textContent = "录制动作";
    setNotice("录制达到 30,000 帧上限，已自动停止。");
    return;
  }
  animationRecording.frames.push({
    time: Number(data.time.toFixed(3)),
    root: Array.from(data.qpos.slice(0, 7), (value) => Number(value.toFixed(6))),
    joints: jointAddresses.map(({ qpos }) => Number(data.qpos[qpos].toFixed(6))),
    command: Array.from(simulation.command, (value) => Number(value.toFixed(4))),
    action: Array.from(simulation.action, (value) => Number(value.toFixed(4))),
  });
  $("exportMotion").disabled = animationRecording.frames.length === 0;
}

function exportAnimation() {
  if (!animationRecording.frames.length) return;
  const payload = {
    schema: "origo.animation.v1",
    robot: activeRobotKey,
    policy: activePolicyKey,
    fps: Number((1 / actualPolicyDt).toFixed(3)),
    jointNames: robots[activeRobotKey].jointNames,
    frames: animationRecording.frames,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload)], { type: "application/json" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: `origo-animation-${new Date().toISOString().replaceAll(":", "-")}.json` });
  link.click();
  URL.revokeObjectURL(url);
  setNotice(`已导出 ${animationRecording.frames.length} 帧动画资产。`);
}

function updatePointer(event) {
  const bounds = view.renderer.domElement.getBoundingClientRect();
  pointer.set((event.clientX - bounds.left) / bounds.width * 2 - 1, -((event.clientY - bounds.top) / bounds.height) * 2 + 1);
  raycaster.setFromCamera(pointer, view.camera);
}

function robotHit(event) {
  updatePointer(event);
  return raycaster.intersectObject(robot, true)[0];
}

function installRobotDrag() {
  const canvas = view.renderer.domElement;
  canvas.addEventListener("dblclick", userControls.setWalkTarget);
  // 触屏没有双击：长按地面设行走目标，按压缩放圈给进度反馈。
  const pressRing = document.createElement("div");
  pressRing.className = "press-ring";
  pressRing.hidden = true;
  $("trackerViewport").append(pressRing);
  const longPress = createLongPress({
    onStart: (x, y) => {
      const bounds = canvas.getBoundingClientRect();
      pressRing.style.left = `${x - bounds.left}px`;
      pressRing.style.top = `${y - bounds.top}px`;
      pressRing.hidden = false;
      pressRing.style.animation = "none";
      void pressRing.offsetWidth;
      pressRing.style.animation = "";
    },
    onCancel: () => { pressRing.hidden = true; },
    onTrigger: (x, y) => {
      pressRing.hidden = true;
      userControls.setWalkTarget({ button: 0, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
    },
  });
  canvas.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || event.button !== 0 || !data || robotDrag) return;
    longPress.start(event.pointerId, event.clientX, event.clientY);
  });
  canvas.addEventListener("pointermove", (event) => { longPress.move(event.pointerId, event.clientX, event.clientY); });
  canvas.addEventListener("pointerup", (event) => { longPress.release(event.pointerId); });
  canvas.addEventListener("pointercancel", (event) => { longPress.release(event.pointerId); });
  const pointOnDragPlane = (target) => raycaster.ray.intersectPlane(dragPlane, target);
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !data) return;
    const hit = robotHit(event);
    if (!hit) return;
    dragPlane.setFromNormalAndCoplanarPoint(view.camera.getWorldDirection(new THREE.Vector3()), hit.point);
    const start = pointOnDragPlane(new THREE.Vector3());
    if (!start) return;
    robotDrag = { start, vector: new THREE.Vector3() };
    view.orbit.enabled = false;
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = "grabbing";
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  canvas.addEventListener("pointermove", (event) => {
    if (!robotDrag) {
      canvas.style.cursor = robotHit(event) ? "pointer" : "";
      return;
    }
    updatePointer(event);
    const end = pointOnDragPlane(new THREE.Vector3());
    if (!end) return;
    robotDrag.vector.copy(end).sub(robotDrag.start).clampLength(0, 1.15);
    const length = robotDrag.vector.length();
    dragArrow.position.copy(robotDrag.start);
    dragArrow.setDirection(length > .001 ? robotDrag.vector.clone().normalize() : new THREE.Vector3(1, 0, 0));
    dragArrow.setLength(length, .13, .07);
    dragArrow.visible = true;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  const release = (event) => {
    if (!robotDrag || !data) return;
    const impulse = robotDrag.vector.clone().multiplyScalar(4.8);
    data.qvel[0] += impulse.x;
    data.qvel[1] += impulse.y;
    data.qvel[2] += impulse.z;
    dragArrow.visible = false;
    robotDrag = null;
    view.orbit.enabled = true;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    canvas.style.cursor = "";
    if (impulse.lengthSq() > .0025) setNotice("已向机器人施加拖拽向量。", false);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  canvas.addEventListener("pointerup", release, true);
  canvas.addEventListener("pointercancel", release, true);
}

const simulationLifecycle = createSimulationLifecycle({
  document,
  getContext: getRuntimeContext,
  period: () => actualPolicyDt * 1000,
  step: async (isCurrent) => {
    userControls.pollGamepad();
    if (userControls.walkTarget) userControls.recomputeCommand();
    const inferStart = performance.now();
    if (!await policyRuntime.step(isCurrent) || !isCurrent()) return;
    lastInferMs = performance.now() - inferStart;
    for (let index = 0; index < physicsStepsPerPolicy; index += 1) {
      policyRuntime.applyControl();
      mujoco.mj_step(model, data);
    }
    simulation.elapsed = data.time;
    osdStepCount += 1;
    if (animationRecording.active) captureAnimationFrame();
    if (activePolicy.mode === "supermimic") {
      simulation.referenceFrame += 1;
      if (simulation.referenceFrame >= referenceClip.frames) {
        reset();
        setNotice("参考动作播放完毕，已回到起点。");
      }
    }
    if (data.qpos[2] < -0.2) {
      reset();
      setNotice("机器人离开场地，已自动重置。");
    }
  },
  onError: (error) => {
    setStatus(`运行失败：${error.message}`, "error");
    setNotice(error.message, true);
  },
  onStateChange: (running, reason) => {
    $("start").textContent = reason === "hidden" || reason === "suspended" ? "继续" : running ? "暂停" : "开始";
    if (reason === "hidden") setStatus("已暂停（页面不可见）", "ready");
  },
});

function startSimulation() {
  return simulationLifecycle.start();
}

let renderLoopActive = false, renderFrameHandle = null;
let lastFrameTs = null, fpsEma = 0, osdLastDraw = 0;
let osdStepCount = 0, osdLastSteps = 0, osdHzLastTs = 0;
function renderFrame(timestamp) {
  const now = Number.isFinite(timestamp) ? timestamp : performance.now();
  if (lastFrameTs !== null && now > lastFrameTs) {
    const instant = 1000 / (now - lastFrameTs);
    fpsEma = fpsEma ? fpsEma * .9 + instant * .1 : instant;
  }
  lastFrameTs = now;
  if (qualityPreference === "auto") fpsGovernor.frame(now, sessionFloor);
  updateRobot();
  const rootBody = bodyNodes.get("base_link");
  if (rootBody) {
    if (odometerX !== null) odometer += Math.hypot(rootBody.position.x - odometerX, rootBody.position.y - odometerY);
    odometerX = rootBody.position.x; odometerY = rootBody.position.y;
  }
  if (rootBody && cameraPreset === "fpv") {
    view.camera.position.set(rootBody.position.x, rootBody.position.y, rootBody.position.z + .22);
    view.camera.lookAt(rootBody.position.x + 1, rootBody.position.y, rootBody.position.z + .12);
  } else if (rootBody && cameraFollowEnabled) followRobot(view.camera, view.orbit, rootBody.position, cameraFollowVerticalOffset);
  updateReferenceScene();
  $("clock").textContent = `${simulation.elapsed.toFixed(2)} s`;
  if (userControls.walkTarget) walkTargetMarker.scale.setScalar(1 + Math.sin(now * .005) * .08);
  telemetry.updateTelemetry();
  if (now - osdLastDraw > 250) {
    osdLastDraw = now;
    $("osdFps").textContent = `${Math.round(fpsEma)} FPS`;
    // 实测策略步频：暂停或掉速时如实显示，而不是标称周期。
    const measuredHz = osdHzLastTs ? (osdStepCount - osdLastSteps) * 1000 / (now - osdHzLastTs) : 0;
    osdLastSteps = osdStepCount; osdHzLastTs = now;
    $("osdHz").textContent = `${Math.round(measuredHz)} HZ`;
    $("devHz").textContent = `${Math.round(measuredHz)} Hz`;
    $("devInferMs").textContent = `${lastInferMs.toFixed(1)} ms`;
    // 收起态也保留关键摘要：控制=当前指令+高度，遥测=Hz/推理/接触。
    if (data) {
      $("libControlSummary").innerHTML = `vx <b>${simulation.command[0].toFixed(2)}</b> vy <b>${simulation.command[1].toFixed(2)}</b> ω <b>${simulation.command[2].toFixed(2)}</b> 高 <b>${data.qpos[2].toFixed(2)}m</b>`;
      $("libTelemetrySummary").innerHTML = `<b>${Math.round(measuredHz)}Hz</b> 推理 <b>${lastInferMs.toFixed(1)}ms</b> 接触 <b>${data.ncon ?? 0}</b>`;
    }
    $("osdDist").textContent = `${odometer.toFixed(1)} M`;
    $("osdTier").textContent = effectiveTier().toUpperCase();
    $("inputMode").textContent = lastInput ? ({ keyboard: "键盘", touch: "触屏", mouse: "鼠标", pen: "触控笔", gamepad: "手柄" })[lastInput] || lastInput : "自动";
  }
  view.orbit.update();
  view.renderer.render(view.scene, view.camera);
  renderFrameHandle = requestAnimationFrame(renderFrame);
}
function startRenderLoop() {
  if (renderLoopActive && renderFrameHandle === null) renderFrameHandle = requestAnimationFrame(renderFrame);
}
function stopRenderLoop() {
  if (renderFrameHandle !== null) { cancelAnimationFrame(renderFrameHandle); renderFrameHandle = null; }
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopRenderLoop();
  else { fpsGovernor.reset(); startRenderLoop(); }
});

for (const [key, config] of Object.entries(robots)) $("robotModel").add(new Option(`机器人 · ${config.name}`, key));
populatePolicies(activeRobotKey, activePolicyKey);
$("robotModel").onchange = () => loadSelection($("robotModel").value).catch((error) => setNotice(error.message, true));
$("policy").onchange = () => loadSelection(activeRobotKey, $("policy").value).catch((error) => setNotice(error.message, true));
$("motionClip").onchange = async () => {
  if (selectionBusy || activePolicy?.mode !== "supermimic") return;
  setSelectionBusy(true);
  try {
    await stopSimulation();
    referenceClip = referenceCatalog.clips.find((clip) => clip.id === $("motionClip").value);
    if (!referenceClip) throw new Error("未找到所选 SuperMimic 动作轨迹");
    syncMotionChips();
    reset();
  } catch (error) {
    setNotice(error.message || String(error), true);
  } finally {
    setSelectionBusy(false);
  }
};
$("recordMotion").onclick = () => {
  animationRecording.active = !animationRecording.active;
  if (animationRecording.active) animationRecording.frames = [];
  $("recordMotion").textContent = animationRecording.active ? "停止录制" : "录制动作";
  $("exportMotion").disabled = animationRecording.frames.length === 0;
  setNotice(animationRecording.active ? "开始录制仿真动作。" : `录制结束，共 ${animationRecording.frames.length} 帧。`);
};
$("exportMotion").onclick = exportAnimation;

async function requestSimulatorFullscreen() {
  if (document.fullscreenElement || !document.documentElement.requestFullscreen) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: "hide" });
  } catch {
    setNotice("当前浏览器未授予全屏权限，可继续在页面内运行。", true);
  }
}

$("start").onclick = async () => {
  if (selectionBusy || !policySession) return;
  // 全屏由 HUD 的全屏按钮显式控制，不在「开始/继续」里隐式触发：
  // 之前这里用 !simulation.running 判定「首次启动」，会把「继续」（页面隐藏后自动暂停）
  // 也当成首次启动，导致点「继续」偶发进入全屏。
  if (simulation.running) {
    void stopSimulation();
    $("start").textContent = "继续";
    return;
  }
  startSimulation();
};
$("reset").onclick = async () => {
  if (selectionBusy) return;
  setSelectionBusy(true);
  const resume = simulation.running;
  await stopSimulation();
  reset();
  setSelectionBusy(false);
  if (resume) startSimulation();
};
// 顶栏换行时高度会变，浮层顶边跟随实测高度，避免压住顶栏。
const topBar = document.querySelector(".top-bar");
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--hud-top", `${topBar.getBoundingClientRect().bottom + 35}px`);
}).observe(topBar);

// 借鉴 BE UNLIMITED 的 IA：场景恒为 hero，库（外观/场景/控制/遥测）可折叠。
// 桌面 ≥1100px：场景下方可折叠库行；移动 <1100px：底部 tab 单开抽屉、默认全收。
const libMedia = matchMedia("(min-width: 980px)");
const libs = { appearance: $("libAppearance"), scene: $("libScene"), control: $("libControl"), telemetry: $("libTelemetry") };
let activeLib = null;

function syncLibFolds() {
  for (const node of Object.values(libs)) {
    const fold = node.querySelector(".lib-fold");
    const collapsed = node.classList.contains("collapsed");
    fold.textContent = collapsed ? "+" : "−";
    fold.setAttribute("aria-expanded", String(!collapsed));
  }
}
function foldLib(key, open) {
  libs[key].classList.toggle("collapsed", !open);
  syncLibFolds();
  if (open && key === "telemetry") telemetry.drawActionChart();
}
function syncSetupTabs() {
  for (const tab of document.querySelectorAll("#setupTabs [data-lib]")) {
    const on = tab.dataset.lib === activeLib;
    tab.classList.toggle("on", on);
    tab.setAttribute("aria-expanded", String(on));
    tab.querySelector(".pm").textContent = on ? "−" : "+";
  }
}
function renderDrawer() {
  const drawer = $("setupDrawer");
  drawer.hidden = activeLib === null;
  for (const [key, node] of Object.entries(libs)) if (key !== activeLib) $("dock").append(node);
  $("cmdPanel").hidden = true;
  $("monitorPanel").hidden = true;
  if (activeLib) {
    drawer.append(libs[activeLib]);
    libs[activeLib].classList.remove("collapsed");
    if (activeLib === "control") { $("wbCmdSlot").append($("cmdPanel")); $("cmdPanel").hidden = false; }
    if (activeLib === "telemetry") { $("wbTelemetrySlot").append($("monitorPanel")); $("monitorPanel").hidden = false; telemetry.drawActionChart(); }
  } else {
    $("scene").append($("cmdPanel"), $("monitorPanel"));
  }
  syncLibFolds();
}
function layoutLibs() {
  const desktop = libMedia.matches;
  $("dock").hidden = !desktop;
  $("setupTabs").hidden = desktop;
  if (desktop) {
    activeLib = null;
    $("setupDrawer").hidden = true;
    for (const node of Object.values(libs)) $("dock").append(node);
    $("wbCmdSlot").append($("cmdPanel"));
    $("wbTelemetrySlot").append($("monitorPanel"));
    $("cmdPanel").hidden = false;
    $("monitorPanel").hidden = false;
    syncLibFolds();
  } else {
    renderDrawer();
  }
  syncSetupTabs();
  syncScenePresets();
}
for (const [key, node] of Object.entries(libs)) {
  node.querySelector(".lib-fold").onclick = () => foldLib(key, node.classList.contains("collapsed"));
}
for (const tab of document.querySelectorAll("#setupTabs [data-lib]")) {
  tab.onclick = () => { activeLib = activeLib === tab.dataset.lib ? null : tab.dataset.lib; renderDrawer(); syncSetupTabs(); };
}
libMedia.addEventListener("change", layoutLibs);
// 移动端点抽屉/tab 以外即收起。
document.addEventListener("pointerdown", (event) => {
  if (libMedia.matches || activeLib === null) return;
  if ($("setupDrawer").contains(event.target) || $("setupTabs").contains(event.target) || $("topTools").contains(event.target)) return;
  activeLib = null; renderDrawer(); syncSetupTabs();
});

// 外观卡片：真实渲染缩略图（previews/<id>.png）；图缺失时退回三段色块，不会出现空白卡。
function buildAppearanceCards() {
  const wrap = $("appearanceCards");
  wrap.textContent = "";
  for (const skin of APPEARANCE_SKINS) {
    const card = document.createElement("button");
    card.className = "cardlet";
    card.dataset.appearance = skin.id;
    card.setAttribute("aria-pressed", String(skin.id === appearancePreference));
    const baseColor = skin.groups?.body?.color || "#d8bd8d";
    const tones = [baseColor, skin.groups?.legs?.color || baseColor, skin.groups?.arms?.color || baseColor]
      .map((color) => `<i style="background:${color}"></i>`).join("");
    card.innerHTML = `<span class="swatch"><span class="tones">${tones}</span><img class="thumb" alt="" loading="lazy" src="${publicAsset(`previews/${skin.id}.png`)}" onerror="this.remove()"></span><span class="nm">${skin.title}</span>`;
    card.onclick = () => setAppearance(skin.id);
    wrap.append(card);
  }
  if (customSkin) {
    const card = document.createElement("button");
    card.className = "cardlet";
    card.dataset.appearance = "custom";
    card.setAttribute("aria-pressed", String(appearancePreference === "custom"));
    const baseColor = customSkin.groups?.body?.color || "#cccccc";
    const tones = [baseColor, customSkin.groups?.legs?.color || baseColor, customSkin.groups?.arms?.color || baseColor]
      .map((color) => `<i style="background:${color}"></i>`).join("");
    card.innerHTML = `<span class="swatch"><span class="tones">${tones}</span></span><span class="nm">${customSkin.title || "自定义"}</span>`;
    card.title = "自定义外观（调色台导出或导入的 JSON）";
    card.onclick = () => setAppearance("custom");
    wrap.append(card);
  }
  syncAppearanceCards();
}
function syncAppearanceCards() {
  for (const card of document.querySelectorAll("#appearanceCards [data-appearance]")) {
    const on = card.dataset.appearance === appearancePreference;
    card.classList.toggle("sel", on);
    card.setAttribute("aria-pressed", String(on));
  }
}

// 导入外观 JSON：立即套用并记在本地；不写进仓库，也不参与构建。
function importAppearanceFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const skin = JSON.parse(String(reader.result));
      if (skin?.schema !== "roborigo-appearance/2" || !skin.groups?.body?.color) {
        throw new Error("不是 roborigo-appearance/2 外观文件（需要 schema 与 groups.body.color）");
      }
      customSkin = skin;
      localStorage.setItem("zeroth-sim-appearance-custom", JSON.stringify(skin));
      setAppearance("custom");
      setNotice(`已应用外观「${skin.title || skin.id || "自定义"}」。`);
    } catch (error) {
      setNotice(`外观导入失败：${error.message}`, true);
    }
  };
  reader.readAsText(file);
}
$("appearanceImport").onclick = () => $("appearanceFile").click();
$("appearanceFile").onchange = (event) => {
  importAppearanceFile(event.target.files?.[0]);
  event.target.value = "";
};
// 把 JSON 直接拖到外观栏同样生效。
const appearanceLib = $("libAppearance");
appearanceLib.addEventListener("dragover", (event) => { event.preventDefault(); appearanceLib.classList.add("drop"); });
appearanceLib.addEventListener("dragleave", () => appearanceLib.classList.remove("drop"));
appearanceLib.addEventListener("drop", (event) => {
  event.preventDefault();
  appearanceLib.classList.remove("drop");
  importAppearanceFile(event.dataTransfer?.files?.[0]);
});

const presetButtons = [...document.querySelectorAll("[data-scene-preset]")];
function syncScenePresets() {
  for (const button of presetButtons) button.classList.toggle("active", button.dataset.scenePreset === terrainState.kind);
}
for (const button of presetButtons) {
  button.onclick = async () => {
    if (selectionBusy || !baseSceneXml) return;
    const previousKind = terrainState.kind;
    terrainState.kind = button.dataset.scenePreset;
    try {
      await applyTerrain();
    } catch (error) {
      // 应用失败时回到旧预设，避免高亮与实际场景不一致。
      terrainState.kind = previousKind;
      syncScenePresets();
      setNotice(error.message || String(error), true);
    }
  };
}

// 机器人配色：切换即重着色当前机器人，并记忆偏好；语义 rgba 网格不受影响。
function setAppearance(key) {
  appearancePreference = key;
  writePreference("zeroth-sim-appearance", key);
  applyAppearance(robot, key);
  syncAppearanceCards();
}
buildAppearanceCards();

let cameraFollowEnabled = true;
let cameraPreset = "orbit";
let lastInferMs = 0;
function resetView() {
  const config = robots[activeRobotKey];
  view.camera.position.fromArray(config.camera);
  view.orbit.target.set(0, 0, config.target);
  const rootBody = bodyNodes.get("base_link");
  if (rootBody) cameraFollowVerticalOffset = view.orbit.target.z - rootBody.position.z;
  view.orbit.update();
}
$("hudResetView").onclick = resetView;
// 中键平移时停止跟随机身：camera-follow 每帧把 orbit.target 拉回机器人，
// 否则一松手视角就弹回去，等于没有平移。
view.renderer.domElement.addEventListener("pointerdown", (event) => {
  if (event.button === 1) cameraFollowEnabled = false;
});
$("cameraPreset").onchange = (event) => {
  cameraPreset = event.target.value;
  cameraFollowEnabled = cameraPreset === "follow" || cameraPreset === "fpv";
  view.orbit.autoRotate = cameraPreset === "spin";
  view.orbit.enabled = cameraPreset !== "fpv";
  if (cameraPreset === "orbit" || cameraPreset === "spin") resetView();
};
$("hudScreenshot").onclick = () => {
  view.renderer.render(view.scene, view.camera);
  const link = document.createElement("a");
  link.download = `zeroth-simulator-${Date.now()}.png`;
  link.href = view.renderer.domElement.toDataURL("image/png");
  link.click();
  setNotice("已保存截图。");
};
$("hudFullscreen").onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else void requestSimulatorFullscreen();
};
$("hudManual").onclick = () => onboarding.open();
$("devCopyState").onclick = async () => {
  const ctx = getRuntimeContext();
  if (!ctx.data) return;
  const state = { time: ctx.data.time, qpos: Array.from(ctx.data.qpos), qvel: Array.from(ctx.data.qvel), command: [...ctx.simulation.command], action: [...ctx.simulation.action], ncon: ctx.data.ncon };
  try { await navigator.clipboard.writeText(JSON.stringify(state)); setNotice("已复制状态 JSON。"); }
  catch { setNotice("复制失败：浏览器未授权剪贴板。", true); }
};
// 库行/底栏高度回写 CSS 变量，让画布与浮层让出空间。
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--dock-h", `${libMedia.matches ? $("dock").offsetHeight : 0}px`);
  document.documentElement.style.setProperty("--tabs-h", `${libMedia.matches ? 0 : $("setupTabs").offsetHeight}px`);
}).observe($("dock"));
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--tabs-h", `${libMedia.matches ? 0 : $("setupTabs").offsetHeight}px`);
}).observe($("setupTabs"));
// 「输入」「视角」浮层要贴在虚拟摇杆上方，摇杆高度随断点变化，实测后回写变量。
const joystickProbe = document.querySelector(".virtual-joystick");
const syncJoystickHeight = () => document.documentElement.style.setProperty("--joy-h", `${joystickProbe?.offsetHeight ?? 0}px`);
if (joystickProbe) new ResizeObserver(syncJoystickHeight).observe(joystickProbe);
syncJoystickHeight();

let hudHidden = new URLSearchParams(location.search).get("hud") === "0";
function applyHudVisibility() {
  document.body.classList.toggle("hud-hidden", hudHidden);
  $("hudRestore").hidden = !hudHidden;
  const url = new URL(location.href);
  if (hudHidden) url.searchParams.set("hud", "0"); else url.searchParams.delete("hud");
  history.replaceState(null, "", url);
}
function toggleHud() { hudHidden = !hudHidden; applyHudVisibility(); }
$("hudHide").onclick = toggleHud;
$("hudRestore").onclick = toggleHud;
document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key.toLowerCase() !== "c") return;
  const target = event.target;
  if (target?.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target?.tagName)) return;
  toggleHud();
});
applyHudVisibility();

$("onboardingReplay").onclick = () => {
  $("topTools").open = false;
  onboarding.open();
};
$("topTools").addEventListener("click", (event) => {
  if (event.target.closest("button, a")) $("topTools").open = false;
});
document.addEventListener("click", (event) => {
  if (!$("topTools").contains(event.target)) $("topTools").open = false;
});
$("cmdClose").onclick = () => { if (libMedia.matches) foldLib("control", false); else { activeLib = null; renderDrawer(); syncSetupTabs(); } };
$("monitorClose").onclick = () => { if (libMedia.matches) foldLib("telemetry", false); else { activeLib = null; renderDrawer(); syncSetupTabs(); } };
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (userControls.walkTarget) { userControls.clearWalkTarget(); userControls.recomputeCommand(); setNotice("已取消自动行走目标。", false); }
  if (!libMedia.matches && activeLib !== null) { activeLib = null; renderDrawer(); syncSetupTabs(); }
});
userControls.install();

setBootStage("$ 正在获取 MuJoCo 物理引擎");
$("robotModel").disabled = $("policy").disabled = true;
initializeMujoco()
  .then(() => {
    setBootStage(`$ 正在加载 ${robots[activeRobotKey].name}`);
    return loadRobotOnly(activeRobotKey);
  })
  .then(() => {
    // 场景里程碑：机器人已经站在场地里，可以转视角、切换场景、拖拽推动它。
    // 策略与 ORT 仍在后台下载，开始按钮待它们就绪后才会点亮。
    $("reset").disabled = false;
    $("robotModel").disabled = false;
    layoutLibs();
    installRobotDrag();
    if (import.meta.env.DEV) {
      window.__simulatorDebug = {
        scenePointToClient: (x, y) => {
          const point = new THREE.Vector3(x, y, -.002).project(view.camera);
          const bounds = view.renderer.domElement.getBoundingClientRect();
          return { x: bounds.left + (point.x + 1) * bounds.width / 2, y: bounds.top + (1 - point.y) * bounds.height / 2, depth: point.z };
        },
        navDiag: () => ({ taskType: activePolicy?.taskType, policyKey: activePolicyKey, kind: terrainState.kind, elements: terrainState.elements.length, hasData: Boolean(data), hasModel: Boolean(model), slots: terrainSlotSet?.size ?? null, busy: selectionBusy }),
        // 机器人当前的屏幕包围盒（CSS 像素），供缩略图取景与调试使用。
        robotScreenBox: () => {
          const box = new THREE.Box3().setFromObject(robot);
          if (box.isEmpty()) return null;
          const bounds = view.renderer.domElement.getBoundingClientRect();
          const corner = new THREE.Vector3();
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (const x of [box.min.x, box.max.x]) {
            for (const y of [box.min.y, box.max.y]) {
              for (const z of [box.min.z, box.max.z]) {
                corner.set(x, y, z).project(view.camera);
                const screenX = bounds.left + (corner.x + 1) * bounds.width / 2;
                const screenY = bounds.top + (1 - corner.y) * bounds.height / 2;
                minX = Math.min(minX, screenX); maxX = Math.max(maxX, screenX);
                minY = Math.min(minY, screenY); maxY = Math.max(maxY, screenY);
              }
            }
          }
          return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
        },
        applyTerrain: () => applyTerrain(),
        setTerrain: (kind, elements) => { terrainState.kind = kind; terrainState.elements = elements; },
        ball: () => {
          if (!model || !data) return null;
          try {
            const id = model.body("soccer_ball").id;
            return Array.from(data.xpos.slice(id * 3, id * 3 + 3));
          } catch {
            return null;
          }
        },
        heap: () => ({ js: performance.memory?.usedJSHeapSize ?? null, ncon: data?.ncon ?? 0 }),
        policyState: () => ({ key: activePolicyKey, mode: activePolicy.mode, input: activePolicy.inputSize, goalInput: activePolicy.goalSize || 0, output: simulation.action.length, base: Array.from(data.qpos.slice(0, 3)), q: jointAddresses.map(a => data.qpos[a.qpos]), command: [...simulation.command], actions: [...simulation.action], firstAction: simulation.actionHistory[0] || [], obs: Array.from(policyRuntime.diagnostics().observation), goal: Array.from(policyRuntime.diagnostics().goal), firstObs: simulation.firstSuperMimicObservation, firstGoal: simulation.firstSuperMimicGoal, obsSize: policyRuntime.diagnostics().observation.length, goalSize: policyRuntime.diagnostics().goal.length, motion: referenceClip?.id || null, frame: simulation.referenceFrame, elapsed: simulation.elapsed, comparison: $("scene").classList.contains("comparison-active"), walkTarget: userControls.walkTarget ? { ...userControls.walkTarget } : null }),
      };
    }
    setBootStage("[完成] 场景已就绪");
    $("bootProgress").classList.remove("indeterminate");
    $("bootProgress").style.width = "100%";
    $("bootProgress").parentElement.setAttribute("aria-valuenow", "100");
    $("bootPercent").textContent = "100%";
    renderLoopActive = true;
    startRenderLoop();
    requestAnimationFrame(revealScene);
    // 场景已可见；策略继续在后台加载，期间不弹"切换"遮罩。
    $("start").disabled = true;
    $("start").title = "策略仍在加载，稍候即可开始";
    setStatus("场景已就绪 · 策略正在后台加载");
    return loadSelection(activeRobotKey, activePolicyKey, { quiet: true });
  })
  .then(() => {
    if (policySession) {
      $("start").title = "";
      setStatus("浏览器物理引擎已就绪", "ready");
    } else {
      $("start").title = "策略加载失败，请重新选择策略重试";
    }
  })
  .catch((error) => {
    setNotice(error.message || String(error), true);
    showFatalError(error);
  });

simulationLifecycle.installVisibilityHandler();

// 引导走完后给一次"以后去哪儿找"的提示；跳过时不打扰。
document.addEventListener("onboarding:finish", () => {
  setNotice("引导已完成；以后可在「工具 → 查看操作引导」里重新查看。");
});

function syncFullscreenButtons() {
  const active = Boolean(document.fullscreenElement);
  $("fullscreen").hidden = active;
  $("exitFullscreen").hidden = !active;
  // HUD 里的全屏按钮是同一个开关：图标/提示随状态切换，再点一次即退出。 const hudFullscreen = $("hudFullscreen");
  const label = active ? "退出全屏" : "全屏显示";
  hudFullscreen.title = label;
  hudFullscreen.setAttribute("aria-label", label);
  hudFullscreen.setAttribute("aria-pressed", String(active));
  hudFullscreen.textContent = active ? "⤡" : "⛶";
}

document.addEventListener("fullscreenchange", syncFullscreenButtons);
syncFullscreenButtons();
$("fullscreen").onclick = () => { void requestSimulatorFullscreen(); };
$("exitFullscreen").onclick = () => document.exitFullscreen?.();
// 工具菜单里的动作点完即收起，避免菜单挡住场景。
for (const item of document.querySelectorAll("#toolsMenu button")) {
  item.addEventListener("click", () => { $("topTools").open = false; });
}
