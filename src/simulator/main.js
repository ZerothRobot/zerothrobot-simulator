import loadMujoco from "@mujoco/mujoco";
import * as ort from "onnxruntime-web/wasm";
import ortMjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import * as THREE from "three";

import { createModuleUrl, createWasmUrl, fetchBinary } from "../shared/binary.js";
import { vector } from "../shared/mjcf.js";
import { createScene } from "./scene.js";
import { createSimulationLifecycle } from "./simulation-lifecycle.js";
import { policiesForRobot } from "./policy-selection.js";
import { BRIDGE_HISTORY_LENGTH, BRIDGE_OBSERVATION_SIZE } from "./bridge.js";
import { M1_EDU_HISTORY_LENGTH, M1_EDU_OBSERVATION_SIZE } from "./m1-edu.js";
import { playSceneGeneration } from "./scene-transition.js";
import { createOnboarding } from "./onboarding.js";
import { assertSimulatorCatalog } from "./catalog-validation.js";
import { createPolicyRuntime } from "./policy-runtime.js";
import { createTelemetry } from "./telemetry.js";
import { createTerrainEditor } from "./terrain-editor.js";
import { createUserControls } from "./user-controls.js";
import { buildRobot, disposeRobot, robotPackage } from "./robot-assets.js";
import { followRobot } from "./camera-follow.js";
import { motionFrame, parseMotionCatalog } from "./supermimic.js";
import {
  elementBoxes,
  profileBoxes,
  rampFaces,
  rampVertices,
  terrainBoxes,
  terrainLabels,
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
let actualPolicyDt = POLICY_DT;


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
    boot.innerHTML = `<div class="boot-terminal"><div class="boot-titlebar" aria-hidden="true"><span class="boot-window-controls"><i></i><i></i><i></i></span><span class="boot-window-title">Simulator — zsh</span></div><div class="boot-terminal-body"><div class="boot-mark">ZEROTH ROBOT / SIMULATOR</div><strong>仿真器无法启动</strong><span id="bootError" class="boot-error-message"></span><span>请确认浏览器已启用 WebGL 与 WebAssembly，然后重新加载页面。</span><button class="boot-retry" type="button" data-retry>重新加载</button></div></div>`;
    boot.querySelector("#bootError").textContent = String(error?.message || error);
    boot.querySelector("[data-retry]").addEventListener("click", () => location.reload());
  }
  setStatus("仿真器无法启动", "error");
}

const view = (() => {
  try {
    return createScene($("trackerViewport"));
  } catch (error) {
    showFatalError(error);
    throw error;
  }
})();

view.renderer.domElement.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  setStatus("渲染上下文已丢失，请刷新页面", "error");
  setNotice("WebGL 上下文已丢失，请刷新页面。", true);
});
const terrainVisual = new THREE.Group();
terrainVisual.name = "simulator-terrain";
view.scene.add(terrainVisual);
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
const walkTargetRing = new THREE.Mesh(
  new THREE.RingGeometry(.17, .205, 40),
  new THREE.MeshBasicMaterial({ color: 0x0f6b72, transparent: true, opacity: .88, side: THREE.DoubleSide, depthWrite: false }),
);
const walkTargetCenter = new THREE.Mesh(
  new THREE.CircleGeometry(.035, 24),
  new THREE.MeshBasicMaterial({ color: 0x6ad5e1, transparent: true, opacity: .96, depthWrite: false }),
);
walkTargetRing.position.z = .008;
walkTargetCenter.position.z = .009;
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
const terrainEditor = createTerrainEditor({
  $, THREE, terrainState, terrainLabels, TERRAIN_AREA,
  isBusy: () => selectionBusy, renderTerrain, applyTerrain, setStatus, setNotice,
});
const userControls = createUserControls({
  $, THREE, terrainState, TERRAIN_AREA, getContext: getRuntimeContext,
  setNotice, startSimulation, updatePointer, raycaster, view, robot, walkTargetMarker,
});
let robotDrag = null;

// 启动阶段只取 MuJoCo：物理模型与渲染网格是"能看见机器人"的前提。
// ORT 与策略推迟到场景出现之后，让用户先看到机器人、先能转视角，
// 而不是盯着进度条等两份 WASM 一起落地。
async function initializeMujoco() {
  const mujocoUrl = await createWasmUrl(publicAsset("wasm/mujoco.wasm"), updateBootProgress);
  mujoco = await loadMujoco({ locateFile: (file) => (file === "mujoco.wasm" ? mujocoUrl : file) });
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
}

function setComparisonMode(enabled) {
  $("scene").classList.toggle("comparison-active", enabled);
  $("motionClip").hidden = !enabled;
  $("motionHud").hidden = !enabled;
  if (enabled) {
    $("cmdPanel").hidden = true;
    $("cmdToggle").setAttribute("aria-expanded", "false");
    userControls.controllerState.keyboardKeys.clear();
    userControls.resetJoysticks();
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
  view.floor.material.color.set(terrainState.kind === "flat" ? 0xe4e9e0 : 0xdfe6dc);
  for (const definition of profileBoxes()) addVisualBox(definition, 0xb0bcb2);
  for (const element of terrainState.elements) for (const definition of elementBoxes(element)) addVisualBox(definition, 0x8fb9bd);
}

function terrainXml(xml = baseSceneXml) {
  const document = new DOMParser().parseFromString(xml, "text/xml");
  const worldbodies = document.querySelectorAll("worldbody");
  const worldbody = worldbodies[worldbodies.length - 1];
  // 保留一个明确的平地碰撞体，移除源场景中的重复平面。
  worldbody.querySelector('geom[name="floor"]')?.remove();
  const definitions = terrainBoxes();
  if (definitions.length > TERRAIN_SLOT_COUNT) throw new Error(`地形最多支持 ${TERRAIN_SLOT_COUNT} 个碰撞组件。`);
  definitions.forEach((definition, index) => {
    const isRamp = definition.type === "ramp";
    if (isRamp) {
      const asset = document.querySelector("asset") || document.documentElement.insertBefore(document.createElement("asset"), worldbody);
      const mesh = document.createElement("mesh");
      mesh.setAttribute("name", `simulator_ramp_${index}`);
      mesh.setAttribute("vertex", rampVertices(definition).join(" "));
      mesh.setAttribute("face", rampFaces.join(" "));
      asset.append(mesh);
    }
    const geom = document.createElement("geom");
    geom.setAttribute("name", `simulator_terrain_${index}`);
    geom.setAttribute("type", isRamp ? "mesh" : "box");
    geom.setAttribute("pos", `${definition.x} ${definition.y} ${definition.z}`);
    if (isRamp) {
      geom.setAttribute("mesh", `simulator_ramp_${index}`);
      geom.setAttribute("euler", `0 0 ${definition.yaw}`);
    } else {
      geom.setAttribute("size", `${definition.sx} ${definition.sy} ${definition.sz}`);
      geom.setAttribute("euler", `0 0 ${definition.yaw || 0}`);
    }
    geom.setAttribute("rgba", "0 0 0 0");
    geom.setAttribute("friction", "0.9 0.1 0.1");
    // Match MuJoCo's stable default contact response instead of the very
    // lightly damped direct-format values that previously allowed foot sink.
    geom.setAttribute("solref", "0.02 1");
    geom.setAttribute("solimp", "0.9 0.95 0.001");
    geom.setAttribute("contype", index < definitions.length ? "1" : "0");
    geom.setAttribute("conaffinity", index < definitions.length ? "1" : "0");
    worldbody.append(geom);
  });
  return new XMLSerializer().serializeToString(document);
}

async function applyTerrain() {
  if (!mujoco || !baseSceneXml || selectionBusy) return;
  setSelectionBusy(true);
  await stopSimulation();
  simulation.running = false;
  $("start").textContent = "开始";
  const definitions = terrainBoxes();
  $("terrainApply").disabled = true;
  setStatus("正在同步地形碰撞…");
  setNotice("正在同步地形碰撞…");
  try {
    if (definitions.length > TERRAIN_SLOT_COUNT) throw new Error(`地形最多支持 ${TERRAIN_SLOT_COUNT} 个碰撞组件。`);
    // 碰撞拓扑属于 MuJoCo 宽相检查的一部分；只编译当前地形，
    // 机器人网格资产继续保留在内存中。
    await new Promise((resolve) => setTimeout(resolve, 0));
    createMujocoModel(terrainXml(), definitions.length);
    if (activePolicy?.mode === "supermimic") referenceData = new mujoco.MjData(model);
    renderTerrain();
    reset();
    setStatus("浏览器物理引擎已就绪", "ready");
    setNotice(`已应用${terrainState.kind === "flat" ? "平地" : "自定义"}地形；物理碰撞已同步。`);
  } finally {
    setSelectionBusy(false);
  }
}

function setSelectionBusy(busy) {
  selectionBusy = busy;
  for (const id of ["robotModel", "policy", "motionClip", "start", "reset", "terrainApply"]) $(id).disabled = busy;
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
      disposeRobot(robot);
      robot.add(visual.group);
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
    setStatus(`加载失败：${error.message || error}`, "error");
    throw error;
  } finally {
    $("robotModel").value = activeRobotKey;
    populatePolicies(activeRobotKey, activePolicyKey);
    setSelectionBusy(false);
    $("start").disabled = $("reset").disabled = !policySession;
    $("recordMotion").disabled = !policySession;
    $("exportMotion").disabled = animationRecording.frames.length === 0;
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
  simulationLifecycle.rebase();
  mujoco.mj_forward(model, data);
  updateRobot();
  if (activePolicy.mode === "supermimic") updateReferenceScene(true);
}

function updateRobotFromData(targetData, nodes) {
  if (!model || !targetData) return;
  for (const [name, node] of nodes) {
    const id = model.body(name).id;
    node.position.fromArray(targetData.xpos, id * 3);
    const matrix = targetData.xmat;
    const offset = id * 9;
    node.quaternion.setFromRotationMatrix(new THREE.Matrix4().set(
      matrix[offset], matrix[offset + 1], matrix[offset + 2], 0,
      matrix[offset + 3], matrix[offset + 4], matrix[offset + 5], 0,
      matrix[offset + 6], matrix[offset + 7], matrix[offset + 8], 0,
      0, 0, 0, 1,
    ));
  }
}

function updateRobot() {
  updateRobotFromData(data, bodyNodes);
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
    if (!await policyRuntime.step(isCurrent) || !isCurrent()) return;
    for (let index = 0; index < physicsStepsPerPolicy; index += 1) {
      policyRuntime.applyControl();
      mujoco.mj_step(model, data);
    }
    simulation.elapsed = data.time;
    if (animationRecording.active) captureAnimationFrame();
    if (activePolicy.mode === "supermimic") {
      simulation.referenceFrame += 1;
      if (simulation.referenceFrame >= referenceClip.frames) reset();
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

function renderFrame(timestamp) {
  const now = Number.isFinite(timestamp) ? timestamp : performance.now();
  updateRobot();
  const rootBody = bodyNodes.get("base_link");
  if (rootBody) followRobot(view.camera, view.orbit, rootBody.position, cameraFollowVerticalOffset);
  updateReferenceScene();
  $("clock").textContent = `${simulation.elapsed.toFixed(2)} s`;
  if (userControls.walkTarget) walkTargetMarker.scale.setScalar(1 + Math.sin(now * .005) * .08);
  telemetry.updateTelemetry();
  view.orbit.update();
  view.renderer.render(view.scene, view.camera);
  requestAnimationFrame(renderFrame);
}

let panelLayer = 3;
function installDraggablePanel(id) {
  const panel = $(id), handle = panel.querySelector(".panel-heading");
  let drag = null;
  panel.addEventListener("pointerdown", () => { panel.style.zIndex = String(++panelLayer); });
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest("button")) return;
    const bounds = panel.getBoundingClientRect();
    drag = { pointerId: event.pointerId, offsetX: event.clientX - bounds.left, offsetY: event.clientY - bounds.top };
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    panel.style.left = `${THREE.MathUtils.clamp(event.clientX - drag.offsetX, 0, Math.max(0, window.innerWidth - panel.offsetWidth))}px`;
    panel.style.top = `${THREE.MathUtils.clamp(event.clientY - drag.offsetY, 0, Math.max(0, window.innerHeight - panel.offsetHeight))}px`;
    panel.style.right = "auto";
    event.preventDefault();
  });
  const release = (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    drag = null;
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
  };
  handle.addEventListener("pointerup", release);
  handle.addEventListener("pointercancel", release);
  window.addEventListener("resize", () => {
    if (!panel.style.left || panel.hidden) return;
    panel.style.left = `${THREE.MathUtils.clamp(parseFloat(panel.style.left), 0, Math.max(0, window.innerWidth - panel.offsetWidth))}px`;
    panel.style.top = `${THREE.MathUtils.clamp(parseFloat(panel.style.top), 0, Math.max(0, window.innerHeight - panel.offsetHeight))}px`;
  });
}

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
  if (!simulation.running && matchMedia("(max-width: 890px), (pointer: coarse)").matches) {
    await requestSimulatorFullscreen();
  }
  if (simulation.running) {
    void stopSimulation();
    $("start").textContent = "继续";
  } else startSimulation();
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
const panelToggles = { cmdPanel: "cmdToggle", monitorPanel: "monitorToggle", terrainPanel: "terrainToggle" };

function setPanelOpen(panelId, open) {
  const panel = $(panelId);
  panel.hidden = !open;
  $(panelToggles[panelId]).setAttribute("aria-expanded", String(open));
  if (open && window.innerWidth <= 890) {
    for (const other of Object.keys(panelToggles)) {
      if (other === panelId) continue;
      $(other).hidden = true;
      $(panelToggles[other]).setAttribute("aria-expanded", "false");
    }
  }
  if (open && panelId === "monitorPanel") telemetry.drawActionChart();
  if (open && panelId === "terrainPanel") terrainEditor.repaintTerrainEditor();
}

for (const [panelId, toggleId] of Object.entries(panelToggles)) {
  $(toggleId).onclick = () => setPanelOpen(panelId, $(panelId).hidden);
}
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
$("cmdClose").onclick = () => setPanelOpen("cmdPanel", false);
$("monitorClose").onclick = () => setPanelOpen("monitorPanel", false);
$("terrainClose").onclick = () => setPanelOpen("terrainPanel", false);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (userControls.walkTarget) { userControls.clearWalkTarget(); userControls.recomputeCommand(); setNotice("已取消自动行走目标。", false); }
  for (const panelId of Object.keys(panelToggles)) {
    if (!$(panelId).hidden) setPanelOpen(panelId, false);
  }
});
userControls.install();
terrainEditor.install();
for (const id of ["cmdPanel", "monitorPanel", "terrainPanel"]) installDraggablePanel(id);

setBootStage("$ 正在获取 MuJoCo 物理引擎");
$("robotModel").disabled = $("policy").disabled = true;
initializeMujoco()
  .then(() => {
    setBootStage(`$ 正在加载 ${robots[activeRobotKey].name}`);
    return loadRobotOnly(activeRobotKey);
  })
  .then(() => {
    // 场景里程碑：机器人已经站在场地里，可以转视角、编辑地形、拖拽推动它。
    // 策略与 ORT 仍在后台下载，开始按钮待它们就绪后才会点亮。
    $("cmdToggle").disabled = false;
    $("monitorToggle").disabled = false;
    $("terrainToggle").disabled = false;
    $("reset").disabled = false;
    $("robotModel").disabled = false;
    installRobotDrag();
    if (import.meta.env.DEV) {
      window.__simulatorDebug = {
        scenePointToClient: (x, y) => {
          const point = new THREE.Vector3(x, y, -.002).project(view.camera);
          const bounds = view.renderer.domElement.getBoundingClientRect();
          return { x: bounds.left + (point.x + 1) * bounds.width / 2, y: bounds.top + (1 - point.y) * bounds.height / 2, depth: point.z };
        },
        policyState: () => ({ key: activePolicyKey, mode: activePolicy.mode, input: activePolicy.inputSize, goalInput: activePolicy.goalSize || 0, output: simulation.action.length, base: Array.from(data.qpos.slice(0, 3)), q: jointAddresses.map(a => data.qpos[a.qpos]), command: [...simulation.command], actions: [...simulation.action], firstAction: simulation.actionHistory[0] || [], obs: Array.from(policyRuntime.diagnostics().observation), goal: Array.from(policyRuntime.diagnostics().goal), firstObs: simulation.firstSuperMimicObservation, firstGoal: simulation.firstSuperMimicGoal, obsSize: policyRuntime.diagnostics().observation.length, goalSize: policyRuntime.diagnostics().goal.length, motion: referenceClip?.id || null, frame: simulation.referenceFrame, elapsed: simulation.elapsed, comparison: $("scene").classList.contains("comparison-active"), walkTarget: userControls.walkTarget ? { ...userControls.walkTarget } : null }),
      };
    }
    setBootStage("[完成] 场景已就绪");
    $("bootProgress").classList.remove("indeterminate");
    $("bootProgress").style.width = "100%";
    $("bootProgress").parentElement.setAttribute("aria-valuenow", "100");
    $("bootPercent").textContent = "100%";
    requestAnimationFrame(renderFrame);
    requestAnimationFrame(revealScene);
    // 场景已可见；策略继续在后台加载，期间不弹"切换"遮罩。
    $("start").disabled = true;
    $("start").title = "策略仍在加载，稍候即可开始";
    setStatus("场景已就绪 · 策略正在后台加载");
    return loadSelection(activeRobotKey, activePolicyKey, { quiet: true });
  })
  .then(() => {
    $("start").title = "";
    setStatus("浏览器物理引擎已就绪", "ready");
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
}

document.addEventListener("fullscreenchange", syncFullscreenButtons);
syncFullscreenButtons();
$("fullscreen").onclick = () => { void requestSimulatorFullscreen(); };
$("exitFullscreen").onclick = () => document.exitFullscreen?.();
