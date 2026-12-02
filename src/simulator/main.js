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
import { BRIDGE_WALK_ACTION_SCALE, BRIDGE_WALK_DEFAULT_POSE, BRIDGE_WALK_PHYSICAL_TO_SIM, BRIDGE_WALK_REFERENCE, bridgeWalkReferenceInput, fromBridgeWalkPolicyOrder } from "./bridge-walk.js";
import { M1_EDU_HISTORY_LENGTH, M1_EDU_OBSERVATION_SIZE } from "./m1-edu.js";
import { bridgeMotionFrame, normalizeMotionOrientation, parseBridgeMotion, rotateMotionToZeroYaw } from "./bridge-motion.js";
import { playSceneGeneration } from "./scene-transition.js";
import { createOnboarding } from "./onboarding.js";
import { assertSimulatorCatalog } from "./catalog-validation.js";
import { createPolicyRuntime } from "./policy-runtime.js";
import { RoboRigoPolicy } from "./rl-jax-policy.js";
import { createTelemetry } from "./telemetry.js";
import { terrainXml } from "./physics-xml.js";
import { createUserControls } from "./user-controls.js";
import { APPEARANCE_SKINS, applyAppearance, buildRobot, DEFAULT_APPEARANCE, disposeRobot, robotPackage } from "./robot-assets.js";
import { followRobot } from "./camera-follow.js";
import {
  bodyOrientation,
  createFirstPersonCamera,
  FPV_FOV,
  EYE_CLEARANCE,
  EYE_DROP,
  lookBy,
  lookTarget,
  resetFirstPersonCamera,
  updateFirstPersonCamera,
} from "./fpv-camera.js";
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

let activeRobotKey = "m1Edu", activePolicyKey = robots.m1Edu.defaultPolicy, selectionBusy = false;
// 根连杆名不写死：新增机器人只要在 robots[*].rootLink 里声明，没有就退回 base_link。
const ROOT_LINK_CANDIDATES = ["base_link", "pelvis", "trunk", "torso_link", "root"];
function rootLinkNode(nodes) {
  const declared = robots[activeRobotKey]?.rootLink;
  if (declared && nodes?.has(declared)) return nodes.get(declared);
  for (const name of ROOT_LINK_CANDIDATES) if (nodes?.has(name)) return nodes.get(name);
  return nodes ? [...nodes.values()][0] ?? null : null;
}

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
  // Mini3 Walk 的 10 帧观测历史（每帧 72 维，见 bridge-walk.js）
  bridgeWalkFrames: [],
  referenceFrame: 0,
  // 部署说明里的固定时延工况缓冲
  imuQueue: [],
  actionPrevious: new Float32Array(21),
  firstSuperMimicObservation: [],
  firstSuperMimicGoal: [],
};
let mujoco, model, data, referenceData, policySession, rlJaxPolicy, activePolicy, jointAddresses, actuatorAddresses, baseSceneXml, activeScenePath, robotVfs, terrainSlotSet;
const policySessionCache = new Map();
const rlJaxPolicyCache = new Map();
let selectionProgressDownloads;
let referenceClip, referenceCatalog, referenceRenderedFrame = -1, referenceGhost;
// Mini3 四动作（v1.1）的参考动作；与 supermimic 的 referenceClip 分开存。
let bridgeMotionClip = null;
let bridgeMotionClipRaw = null;
// 参考虚影的锚点：把 clip 的第 0 帧平移到机器人的初始位姿上（含落地高度差），
// 这样虚影一开始和实体严格重合，之后按参考轨迹相对展开。
// 参考资产的根高/根位置本来都不在本模型的坐标系里（origo clip 0.442 且带 -0.02/-0.01 的偏移，
// Mini3 蒙古舞 clip 起点也不在原点），只补 z 会留下横向错位。
let referenceAnchor = null;
// 足球交互：自由关节地址、拖拽状态、进球计数
let ballAddress = null;
let ballDrag = null;
let goalCount = 0;
// 参考姿态是否归一化到首帧（默认开；dev 钩子可关掉做 A/B）
// 默认不归一化：契约 motion.quaternion_normalization = false，交付包 golden 里的参考就是原始朝向。
// 归一化（q0^-1 · q）会把整段参考旋转一个首帧偏航角 —— 霹雳舞首帧偏航 160°、团身后空翻 -113°，
// 旋转后策略看到的参考与实际不符，是这两段动作脚步发飘/摔倒的主要原因。
let bridgeMotionNormalizeOrientation = false;
// 起始姿态对齐方式：
//   ref=rotate（默认）—— 参考按首帧偏航刚性旋转到 0°（位置/线速度/朝向一起转），
//                       机器人保持单位初始姿态，画面朝向稳定；
//   ref=raw           —— 参考用原始朝向，机器人初始朝向设为参考首帧（?clipalign=0 可再关掉）。
// 两者物理上差一个整体偏航；rotate 的好处是不受各段动作首帧偏航（10.8°/160°/8.4°/-113°）影响。
const referenceAlignMode = (() => {
  if (typeof location === "undefined") return "rotate";
  const value = new URLSearchParams(location.search).get("ref");
  return value === "raw" || value === "rotate" ? value : "rotate";
})();
const clipAlignEnabled = (() => {
  if (typeof location === "undefined") return true;
  if (referenceAlignMode === "rotate") return false; // 参考已旋转，机器人不必再转
  return new URLSearchParams(location.search).get("clipalign") !== "0";
})();
const referenceBodyNodes = new Map();
let physicsStepsPerPolicy = POLICY_PHYSICS_STEPS;
let cameraFollowVerticalOffset = 0;
const firstPerson = createFirstPersonCamera();
// 眼睛相对机身的高度/前向偏移，按当前机器人包围盒算一次（换机器人时重算）。
let firstPersonRig = { eyeHeight: 0.3, eyeForward: 0.32 };
let firstPersonUserFov = null;
// 旧版本存的是调色板 key（titanium…），与当前皮肤 id 不同：不匹配就回落默认，避免"选中态空白"。
// 默认皮肤换成赤金后，仍停在"旧默认"的老访客会被迁移到新默认——否则他们永远看不到新默认。
const PREVIOUS_DEFAULT_APPEARANCE = "warm-sand-3tone";
let appearancePreference = readPreference("zeroth-sim-appearance", DEFAULT_APPEARANCE);
if (appearancePreference === PREVIOUS_DEFAULT_APPEARANCE && DEFAULT_APPEARANCE !== PREVIOUS_DEFAULT_APPEARANCE) {
  appearancePreference = DEFAULT_APPEARANCE;
}
// 外观只有仓库里那 6 套；调色台已删除，不再有"自定义"这一档。
try { localStorage.removeItem("zeroth-sim-appearance-custom"); } catch { /* 隐私模式忽略 */ }
if (!APPEARANCE_SKINS.some((skin) => skin.id === appearancePreference)) appearancePreference = DEFAULT_APPEARANCE;
function currentAppearance() {
  return appearancePreference;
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
  }, error ? 4000 : 3200);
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
    setNotice(`帧率偏低（约 ${Math.round(fps)} fps），已切到「${TIER_LABELS[next]}」画质；可在顶栏改回来。`);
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
// 手柄也要能进来：之前只挂 pointerdown/keydown，所以 OSD 的「输入」永远显示不出手柄。
function noteInputSource(next) {
  if (!next || next === lastInput) return;
  lastInput = next;
  caps = detectCaps();
  autoTier = resolveTier(caps, "auto", lastInput);
  if (TIER_RANK[sessionFloor] > TIER_RANK[autoTier]) sessionFloor = autoTier;
  applyEffectiveQuality();
}

function trackInputType(event) {
  noteInputSource(event.type === "keydown" ? "keyboard" : event.pointerType);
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
  model, data, policySession, rlJaxPolicy, activePolicy, simulation, jointAddresses, actuatorAddresses,
  referenceClip, get bridgeMotionClip() { return bridgeMotionClip; }, terrainSlotSet, selectionBusy,
});
const policyRuntime = createPolicyRuntime({ ort, THREE, getContext: getRuntimeContext });
const telemetry = createTelemetry({ $, getContext: getRuntimeContext });
const userControls = createUserControls({
    onGamepadActivity: () => noteInputSource("gamepad"),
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
    scene: base.scene,
    actuatorNames: base.actuatorNames,
    positionActuator: base.positionActuator,
    frictionStatic: base.frictionStatic,
    frictionDynamic: base.frictionDynamic,
    frictionVelocity: base.frictionVelocity,
    peakSpeed: base.peakSpeed,
    noLoadSpeed: base.noLoadSpeed,
    inputSize: 0,
    goalSize: 0,
    commandRanges: { vx: [0, 0], vy: [0, 0], yaw: [0, 0] },
    commandDefaults: [0, 0, 0],
  };
}

// 只加载机器人与场景（不含策略），这是"场景可见"里程碑的最短路径。
async function loadRobotOnly(robotKey) {
  const config = robots[robotKey];
  const initialPolicy = policies[config.defaultPolicy];
  const scenePath = initialPolicy.scene || config.scene;
  const robotAsset = await robotPackage(robotKey, (progress) => updateBootProgress(progress), scenePath);
  setBootStage("$ 正在构建物理模型与渲染网格");
  const visual = buildRobot(robotAsset);
  const vfs = new mujoco.MjVFS();
  for (const mesh of robotAsset.meshes) vfs.addBuffer(mesh.file, new Uint8Array(mesh.bytes));
  createMujocoModel(terrainXml(robotAsset.physicsXml), terrainBoxes().length, vfs, config, initialPolicy);
  robotVfs?.delete?.();
  robotVfs = vfs;
  baseSceneXml = robotAsset.physicsXml;
  activeScenePath = scenePath;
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
  reset({ notify: false });
  cameraFollowVerticalOffset = view.orbit.target.z - rootLinkNode(bodyNodes).position.z;
  renderTerrain();
  // 首次加载不经过 loadSelection，下拉框要在这里同步，否则会显示成别的机器人。
  $("robotModel").value = robotKey;
  populatePolicies(robotKey, activePolicyKey);
  $("trackerViewport").setAttribute("aria-label", `${config.name} MuJoCo 策略仿真画面`);
}

function createMujocoModel(xml, terrainCount, vfs = robotVfs, config = robots[activeRobotKey], policy = activePolicy) {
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
    const joints = config.jointNames.map((name) => ({
      qpos: nextModel.jnt(name).qposadr,
      dof: nextModel.jnt(name).dofadr,
      // 踝关节在契约里另有 ankle_motor_torque_limit（25 N·m），比通用 effort 更严。
      ankle: /ankle/i.test(name),
    }));
    const actuators = (policy?.actuatorNames || config.actuatorNames).map((name) => nextModel.actuator(name).id);
    const slots = Array.from({ length: terrainCount }, (_, i) => nextModel.geom(`simulator_terrain_${i}`).id);
    try {
      const joint = nextModel.jnt("soccer_ball_free");
      ballAddress = { qpos: joint.qposadr, dof: joint.dofadr };
    } catch {
      ballAddress = null; // 非足球场没有足球
    }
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

// 参考虚影：supermimic（origo）与 Mini3 四动作共用同一套渲染。
function buildReferenceGhost(asset) {
  if (referenceGhost) {
    view.scene.remove(referenceGhost);
    disposeRobot(referenceGhost);
    referenceBodyNodes.clear();
  }
  const visual = buildRobot(asset);
  visual.group.name = "reference-ghost";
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
    // 半透明的参考虚影不投/不接受阴影：投了会像实体，而且地面的"两个影子"会让人误判谁在动。
    node.castShadow = false;
    node.receiveShadow = false;
  });
  referenceGhost = visual.group;
  // 参考虚影暂时不进场景（先关掉）。数据链路全部保留：referenceData 还要用来算落地锚点、
  // 参考时钟/动作名也照常更新，重新启用只需取消下面这一行注释。
  // view.scene.add(referenceGhost);
  visual.nodes.forEach((node, name) => referenceBodyNodes.set(name, node));
  referenceData?.delete?.();
  referenceData = new mujoco.MjData(model);
  referenceRenderedFrame = -1;
}

async function prepareSuperMimicAssets(policy, asset) {
  referenceAnchor = null;
  if (!referenceCatalog) {
    const bytes = await fetchBinary(publicAsset(policy.motionFile));
    referenceCatalog = parseMotionCatalog(new TextDecoder().decode(bytes));
  }
  buildReferenceGhost(asset);
  $("motionClip").replaceChildren(...referenceCatalog.clips.map((clip) => new Option(motionOptionLabel(shortMotionTitle(clip.title), clip.frames / referenceCatalog.fps), clip.id)));
  syncMotionChips();
}

// Mini3 四动作：一段权重 + 多段参考动作，界面上一栏。
async function prepareBridgeMotionAssets(policy, asset) {
  buildReferenceGhost(asset);
  $("motionClip").replaceChildren(...policy.motions.map((motion) => {
    const option = new Option(motionOptionLabel(motion.title, motion.seconds), motion.id);
    if (motion.note) option.title = motion.note;
    return option;
  }));
  $("motionClip").value = policy.motions[0].id;
  await loadBridgeMotionClip(policy, policy.motions[0].id);
  syncMotionChips();
}

async function loadBridgeMotionClip(policy, id) {
  const motion = policy.motions.find((entry) => entry.id === id) ?? policy.motions[0];
  const bytes = await fetchBinary(publicAsset(motion.file));
  bridgeMotionClipRaw = parseBridgeMotion(new TextDecoder().decode(bytes));
  bridgeMotionClip = referenceAlignMode === "rotate"
    ? rotateMotionToZeroYaw(bridgeMotionClipRaw)
    : bridgeMotionClipRaw;
  if (bridgeMotionNormalizeOrientation) bridgeMotionClip = normalizeMotionOrientation(bridgeMotionClip);
  referenceRenderedFrame = -1;
  referenceAnchor = null;
  return bridgeMotionClip;
}

// 跟踪策略的动作片段 chips（借鉴 BE UNLIMITED 的短/长动作 pill）。
function syncMotionChips() {
  if (!$("motionChips")) return;   // 动作片段 chips 已下线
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

// 两种跟踪模式的动作下拉统一成「名称 · N s」；origo 的资产标题带英文尾巴（"行走 · Walk"），显示时去掉。
const shortMotionTitle = (title) => String(title ?? "").split(" · ")[0];
const motionOptionLabel = (title, seconds) => (Number.isFinite(seconds) && seconds > 0
  ? `${title} · ${Math.round(seconds)} s`
  : title);

function addVisualBox(definition, accent = 0x7f9bb0, options = {}) {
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
  // 网顶斜杆要在 x-z 平面内倾斜，绕 y 轴转。
  mesh.rotation.y = definition.pitch || 0;
  mesh.castShadow = options.castShadow !== false;
  mesh.receiveShadow = options.receiveShadow !== false;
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
  // 与 scene.js 的初始地面色保持一致：之前这里写回 0xe4e9e0，把 E2 的加深覆盖掉了。
  view.floor.material.color.set(terrainState.kind === "flat" ? 0xd7ded2 : 0xcfd8ca);
  for (const definition of profileBoxes()) addVisualBox(definition, 0xb0bcb2);
  for (const element of terrainState.elements) for (const definition of elementBoxes(element)) addVisualBox(definition, 0x8fb9bd);
}

// 足球场：草皮贴图（dm_control 素材）+ 球门/广告板（几何体）+ 动态足球。
// 贴图是 4:3，场地也是 4:3，所以标线不会被拉伸；两张图合计约 41 KB。
let soccerTextures = null;
function soccerTextureSet() {
  if (!soccerTextures) {
    const loader = new THREE.TextureLoader();
    const load = (name) => {
      const texture = loader.load(`/textures/soccer/${name}`);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
      return texture;
    };
    const pitch = load("pitch.png");
    // 球面 UV 是等距圆柱投影：球贴图已按 cube 六面烘成经纬图，直接铺一次，不再平铺。
    const ball = load("ball.png");
    soccerTextures = { pitch, ball };
  }
  return soccerTextures;
}

// 球网纹理：程序化网格（白线 + 透明底），避免引额外贴图资源。
let soccerNetTexture = null;
function netGridTexture() {
  if (soccerNetTexture) return soccerNetTexture;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = "rgba(255,255,255,0.92)";
  ctx.lineWidth = 4.5;
  const cells = 8;
  const step = size / cells;
  for (let i = 0; i <= cells; i += 1) {
    ctx.beginPath(); ctx.moveTo(i * step, 0); ctx.lineTo(i * step, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * step); ctx.lineTo(size, i * step); ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  soccerNetTexture = texture;
  return texture;
}

// 门框杆件：两点之间拉一根圆柱（参考实现用 cylinder + capsule 拼门框，这里同款思路）。
function addRod(from, to, radius, material) {
  const start = new THREE.Vector3(from[0], from[1], from[2]);
  const end = new THREE.Vector3(to[0], to[1], to[2]);
  const direction = end.clone().sub(start);
  const length = direction.length();
  if (length < 1e-6) return null;
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 12), material);
  mesh.position.copy(start).add(end).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  terrainVisual.add(mesh);
  return mesh;
}

// 网面：任意四边形（p1→p2 为 U 向、p1→p4 为 V 向），按边长铺网格 UV，格子大小一致。
const NET_TILE = 0.26;
function addNetQuad(p1, p2, p3, p4) {
  const v1 = new THREE.Vector3(...p1);
  const v2 = new THREE.Vector3(...p2);
  const v3 = new THREE.Vector3(...p3);
  const v4 = new THREE.Vector3(...p4);
  const widthU = v1.distanceTo(v2);
  const heightV = v1.distanceTo(v4);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    ...v1.toArray(), ...v2.toArray(), ...v3.toArray(),
    ...v1.toArray(), ...v3.toArray(), ...v4.toArray(),
  ], 3));
  const su = widthU / NET_TILE;
  const sv = heightV / NET_TILE;
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute([
    0, 0, su, 0, su, sv,
    0, 0, su, sv, 0, sv,
  ], 2));
  geometry.computeVertexNormals();
  const texture = netGridTexture().clone();
  texture.needsUpdate = true;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    map: texture, transparent: true, opacity: .32, side: THREE.DoubleSide,
    depthWrite: false, roughness: .95, metalness: 0,
  }));
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  terrainVisual.add(mesh);
  return mesh;
}

// 三角网面（侧网是三角形，用四边形退化 UV 会塌陷）
function addNetTriangle(p1, p2, p3) {
  const v1 = new THREE.Vector3(...p1);
  const v2 = new THREE.Vector3(...p2);
  const v3 = new THREE.Vector3(...p3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    ...v1.toArray(), ...v2.toArray(), ...v3.toArray(),
  ], 3));
  const su = v1.distanceTo(v2) / NET_TILE;
  const sv = v1.distanceTo(v3) / NET_TILE;
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, su, 0, su * .5, sv], 2));
  geometry.computeVertexNormals();
  const texture = netGridTexture().clone();
  texture.needsUpdate = true;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    map: texture, transparent: true, opacity: .34, side: THREE.DoubleSide,
    depthWrite: false, roughness: .95, metalness: 0,
  }));
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  terrainVisual.add(mesh);
  return mesh;
}

function renderFootball() {
  const { length, width, goalW, goalH, goalDepth, postR, netInset, ballR } = FOOTBALL;
  const textures = soccerTextureSet();
  view.floor.material.color.set(0x3d6a3c);
  const pitch = new THREE.Mesh(
    new THREE.PlaneGeometry(length, width),
    new THREE.MeshStandardMaterial({ map: textures.pitch, roughness: .95 }),
  );
  pitch.position.z = 0.003;
  pitch.receiveShadow = true;
  terrainVisual.add(pitch);

  // ---- 球门：标准足球门形制 ----
  // 两根前立柱 + 横梁；网从横梁向后斜下挂到地面后底梁（不是箱子形），
  // 侧面是三角形网，后底梁贴地。参考真实球门的门线/横梁/后支架关系。
  const hl = length / 2;
  const halfW = goalW / 2;
  const steel = new THREE.MeshStandardMaterial({ color: 0xeef3f2, roughness: .34, metalness: .3 });
  for (const side of [1, -1]) {
    const frontX = side * hl;
    const backX = side * (hl + goalDepth);
    const netW = goalW - netInset * 2;
    const netTop = goalH - netInset;
    for (const y of [halfW, -halfW]) {
      addRod([frontX, y, 0], [frontX, y, goalH], postR, steel);                       // 前立柱
      addRod([frontX, y, goalH], [backX, y, 0], postR * 0.75, steel);                 // 斜撑（网顶边）
      addRod([frontX, y, postR * 0.7], [backX, y, postR * 0.7], postR * 0.75, steel); // 地面侧梁
    }
    addRod([frontX, -halfW, goalH], [frontX, halfW, goalH], postR, steel);             // 横梁
    addRod([backX, -halfW, postR * 0.7], [backX, halfW, postR * 0.7], postR * 0.75, steel); // 后底梁
    // 网顶斜面：横梁下方 -> 后底
    addNetQuad(
      [frontX - side * netInset, -netW / 2, netTop],
      [frontX - side * netInset, netW / 2, netTop],
      [backX, netW / 2, netInset],
      [backX, -netW / 2, netInset],
    );
    // 两侧三角网：立柱 -> 横梁 -> 后底
    for (const y of [netW / 2, -netW / 2]) addNetTriangle(
      [frontX - side * netInset, y, 0],
      [frontX - side * netInset, y, netTop],
      [backX, y, netInset],
    );
  }

  for (const board of footballBoards()) addVisualBox(board, 0xd8dde2);

  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(ballR, 24, 16),
    new THREE.MeshStandardMaterial({ map: textures.ball, roughness: .55 }),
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
    reset({ notify: false });
    setStatus("物理引擎已就绪", "ready");
    // 说清"切到了哪个预设"，而不是笼统地说"已应用自定义地形"。
  const presetLabel = document.querySelector(`[data-scene-preset="${terrainState.kind}"]`)?.textContent?.trim();
  setNotice(`已切换到「${presetLabel || (terrainState.kind === "flat" ? "平地训练场" : "该地形")}」，碰撞同步完成。`);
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
    // 下拉只显示行为本身（速度跟踪 / 全身动作跟踪）；参数细节留给 title 与遥测。
    .map(([key, policy]) => new Option(policy.label ?? `${policy.taskLabel} · ${policy.name}`, key, false, key === selected)));
}

/**
 * rlJax 策略的"伪会话"：只提供 policy-runtime 用到的字段（输入输出名与维度）。
 * 真正的推理在 RoboRigoPolicy.forward 里，ONNX 会话对这条路径没有任何作用。
 */
function createRlJaxSessionStub(policy, robot) {
  const inputName = "obs";
  const outputName = "action";
  const joints = robot.jointNames.length;
  return {
    inputNames: [inputName],
    outputNames: [outputName],
    inputMetadata: [{ name: inputName, shape: [1, policy.inputSize] }],
    outputMetadata: [{ name: outputName, shape: [1, policy.outputDim ?? joints] }],
    run: async () => {
      throw new Error("rlJax 策略使用 JS 前向，不应调用 ONNX 会话");
    },
  };
}

async function loadSelection(robotKey, policyKey = robots[robotKey].defaultPolicy, { quiet = false } = {}) {
  if (selectionBusy) return;
  const wasRunning = simulation.running;
  setSelectionBusy(true);
  if (!quiet) showSelectionProgress(`正在切换至 ${robots[robotKey].name}`);
  await stopSimulation();
  const nextPolicy = policies[policyKey];
  let session, visual, vfs, robotAsset, nextRlJaxPolicy;
  try {
    if (!nextPolicy || nextPolicy.robot !== robotKey) throw new Error("机器人与策略不匹配");
    if (!model) setBootStage(`$ 正在加载 ${robots[robotKey].name} 与策略资源`);
    if (!quiet) setSelectionProgressStage("正在并行获取机器人与策略资源");
    setStatus(`正在加载 ${robots[robotKey].name}…`);
    const scenePath = nextPolicy.scene || robots[robotKey].scene;
    const changeRobot = !model || robotKey !== activeRobotKey || scenePath !== activeScenePath;
    const cachedSession = policySessionCache.get(policyKey);
    const robotTask = changeRobot ? robotPackage(robotKey, (progress, file) => updateSelectionDownload(`robot:${robotKey}:${file}`, progress), scenePath) : Promise.resolve(null);
    // rlJax 策略的推理走浏览器原生 JS 前向（RoboRigoPolicy），ONNX 只是历史遗留的并行文件：
    // 以前这里照样下载 ONNX 并建 ORT 会话，多花 ~1.2 MB 下载与一次 wasm 会话初始化，纯属浪费。
    const usesOnnx = nextPolicy.mode !== "rlJax";
    // 策略权重与 ORT 的 WASM 互不依赖，并行取；只在建会话前才需要两者都到齐。
    const bytesTask = !usesOnnx || cachedSession
      ? null
      : fetchBinary(publicAsset(nextPolicy.file), (progress) => updateSelectionDownload(`policy:${policyKey}`, progress));
    const sessionTask = !usesOnnx
      ? Promise.resolve(createRlJaxSessionStub(nextPolicy, robots[robotKey]))
      : cachedSession || (async () => {
        const [modelBytes] = await Promise.all([bytesTask, loadOrtRuntime()]);
        return ort.InferenceSession.create(new Uint8Array(modelBytes), { executionProviders: ["wasm"] });
      })();
    if (usesOnnx && !policySessionCache.has(policyKey)) {
      policySessionCache.set(policyKey, sessionTask);
      sessionTask.catch(() => policySessionCache.delete(policyKey));
    }
    const jsPolicyTask = nextPolicy.mode === "rlJax"
      ? rlJaxPolicyCache.get(policyKey) || (async () => {
        const [manifestBytes, weightBytes] = await Promise.all([
          fetchBinary(publicAsset(nextPolicy.jsManifest)),
          fetchBinary(publicAsset(nextPolicy.jsWeights), (progress) => updateSelectionDownload(`policy:${policyKey}:js`, progress)),
        ]);
        const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
        return new RoboRigoPolicy(manifest, weightBytes);
      })()
      : Promise.resolve(null);
    if (nextPolicy.mode === "rlJax" && !rlJaxPolicyCache.has(policyKey)) {
      rlJaxPolicyCache.set(policyKey, jsPolicyTask);
      jsPolicyTask.catch(() => rlJaxPolicyCache.delete(policyKey));
    }
    [session, robotAsset, nextRlJaxPolicy] = await Promise.all([sessionTask, robotTask, jsPolicyTask]);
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
      createMujocoModel(terrainXml(robotAsset.physicsXml), terrainBoxes().length, vfs, robots[robotKey], nextPolicy);
      robotVfs?.delete?.(); robotVfs = vfs; vfs = null;
      baseSceneXml = robotAsset.physicsXml;
      activeScenePath = scenePath;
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
    if (nextPolicy.mode === "bridgeMotion") {
      setSelectionProgressStage("正在加载 Mini3 动作参考");
      await prepareBridgeMotionAssets(nextPolicy, robotAsset || await robotPackage(robotKey));
    } else {
      bridgeMotionClip = null;
      bridgeMotionClipRaw = null;
    }
    policySession = session; session = null;
    rlJaxPolicy = nextRlJaxPolicy;
    activeRobotKey = robotKey; activePolicyKey = policyKey; activePolicy = nextPolicy;
    simulation.action = new Float32Array(robots[robotKey].jointNames.length);
    userControls.controllerState.keyboardKeys.clear(); userControls.resetJoysticks(); simulation.command.fill(0);
    userControls.configureCommandControls(); userControls.recomputeCommand();
    setComparisonMode(nextPolicy.mode === "supermimic" || nextPolicy.mode === "bridgeMotion");
    if (nextPolicy.mode === "supermimic") {
      $("motionClip").value = referenceClip?.id && referenceCatalog.clips.some((clip) => clip.id === referenceClip.id) ? referenceClip.id : referenceCatalog.clips[0].id;
      referenceClip = referenceCatalog.clips.find((clip) => clip.id === $("motionClip").value);
    } else if (nextPolicy.mode !== "bridgeMotion") {
      referenceClip = null; if (referenceGhost) referenceGhost.visible = false;
    }
    $("policy").title = `${activePolicy.name} — ${activePolicy.note}`;
    $("trackerViewport").setAttribute("aria-label", `${robots[robotKey].name} MuJoCo 策略仿真画面`);
    $("actionValues").setAttribute("aria-label", `当前 ${simulation.action.length} 维动作输出`);
    reset({ notify: false });
    cameraFollowVerticalOffset = view.orbit.target.z - rootLinkNode(bodyNodes).position.z;
    renderTerrain(); telemetry.drawActionChart();
    setStatus("物理引擎已就绪", "ready");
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
      reset({ notify: false });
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
    // 外观缩略图是按机器人出的：换机器人后必须重画卡片，否则还是上一台的图。
    buildAppearanceCards();
    $("start").disabled = $("reset").disabled = !policySession;
    // 默认即运行：首屏策略就绪后直接开始；切换前在运行则恢复运行。
    if (policySession && (quiet || wasRunning)) startSimulation();
  }
}

/**
 * 把默认姿态放到"脚刚好触地"的高度。
 * 直接按配置的高度放会有两种失败：悬空 -> 起步时自由落体砸一下；陷进地面 ->
 * 接触求解器用一帧把机身顶出去（Mini3 之前陷 2.25 cm，起步被弹起 15 cm）。
 * 这里只用与地面（worldbody）之间的接触判断，不受机器人自身穿插干扰。
 */
function settleSpawnHeight(target = data) {
  const deepestGroundContact = () => {
    let count = 0, deepest = 0;
    for (let index = 0; index < target.ncon; index += 1) {
      const contact = typeof target.contact.get === "function" ? target.contact.get(index) : target.contact[index];
      if (!contact) continue;
      const bodyA = model.geom_bodyid[contact.geom1];
      const bodyB = model.geom_bodyid[contact.geom2];
      if (bodyA !== 0 && bodyB !== 0) continue; // 只认"与地面"的接触
      count += 1;
      if (contact.dist < deepest) deepest = contact.dist;
    }
    return { count, deepest };
  };
  for (let attempt = 0; attempt < 200; attempt += 1) {
    mujoco.mj_forward(model, target);
    const ground = deepestGroundContact();
    if (ground.count > 0) {
      if (ground.deepest > -0.0008) break;                 // 已落地且几乎无穿透
      target.qpos[2] += Math.min(-ground.deepest + 0.0006, 0.02); // 陷进去 -> 抬起来
      continue;
    }
    if (target.qpos[2] - 0.002 < 0.02) break;              // 防御：别把机身降到地面以下
    target.qpos[2] -= 0.002;                               // 悬空 -> 一点点降
  }
  mujoco.mj_forward(model, target);
  target.qvel.fill(0);
}

// 把球放到指定世界坐标（拖拽与"钉住球"共用；物理拍里也会调用，所以必须是模块级函数）。
function setBallPosition(point) {
  if (!ballAddress || !data) return;
  const { length, width, goalW, goalDepth, ballR } = FOOTBALL;
  // 门内允许越过端线（拖到网里就算进球），门外仍然限制在场地内。
  const inMouth = Math.abs(point.y) < goalW / 2 - ballR * 0.5;
  const limitX = (inMouth ? length / 2 + goalDepth : length / 2) - ballR;
  const limitY = inMouth ? goalW / 2 : width / 2 - ballR;
  data.qpos[ballAddress.qpos] = THREE.MathUtils.clamp(point.x, -limitX, limitX);
  data.qpos[ballAddress.qpos + 1] = THREE.MathUtils.clamp(point.y, -limitY, limitY);
  data.qpos[ballAddress.qpos + 2] = ballR + 0.002;
  for (let axis = 0; axis < 6; axis += 1) data.qvel[ballAddress.dof + axis] = 0;
  mujoco.mj_forward(model, data);
}

// 进球判定：球心越过端线、落在门框内、且高度低于横梁 → 加一分并整场复位。
function updateGoalDisplay() {
  const el = $("osdGoals");
  if (el) el.textContent = `进球 ${goalCount}`;
}

function checkGoal() {
  if (!ballAddress || terrainState.kind !== "football" || !data) return;
  const { length, goalW, goalH } = FOOTBALL;
  const x = data.qpos[ballAddress.qpos];
  const y = data.qpos[ballAddress.qpos + 1];
  const z = data.qpos[ballAddress.qpos + 2];
  if (Math.abs(x) < length / 2 || Math.abs(y) > goalW / 2 || z > goalH) return;
  goalCount += 1;
  updateGoalDisplay();
  reset({ notify: false });
  setNotice(`进球！第 ${goalCount} 球，场地已复位。`, false);
}

// notify=false 用于"开机加载 / 切地形 / 切策略 / 自动复位"这些内部调用：
// 那时界面正在展示它们自己的提示，再弹一句"已复位"只会让人以为哪里出错了。
function reset({ notify = true } = {}) {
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
    // 参考资产记的根高与本模型站立高度不一定一致（origo clip 0.442 / 模型 0.40），
    // 让机器人先落到地面，再把同一个偏移给虚影，两边才对得上。
    const clipRoot = [data.qpos[0], data.qpos[1], data.qpos[2]];
    settleSpawnHeight();
    // 只在第 0 帧对齐是不够的：参考整段里根高会上下浮动十几厘米，只补一个初值会让虚影在
    // 蹲下/落地的段落陷进地面。这里在整段上抽样，取各帧"落地所需位移"的最大值，保证整段不穿地。
    const offsetAt = (pose) => {
      referenceData.qpos.set(pose.subarray(0, 7), 0);
      referenceData.qvel.fill(0);
      jointAddresses.forEach((address, index) => { referenceData.qpos[address.qpos] = pose[13 + index]; });
      const before = referenceData.qpos[2];
      settleSpawnHeight(referenceData);
      return referenceData.qpos[2] - before;
    };
    let anchorZ = data.qpos[2] - clipRoot[2];
    const stride = Math.max(1, Math.floor(referenceClip.frames / 24));
    for (let frame = 0; frame < referenceClip.frames; frame += stride) {
      anchorZ = Math.max(anchorZ, offsetAt(motionFrame(referenceClip, frame)));
    }
    referenceAnchor = [data.qpos[0] - clipRoot[0], data.qpos[1] - clipRoot[1], anchorZ];
  } else {
    data.qpos[0] = 0;
    data.qpos[1] = 0;
    data.qpos[2] = activePolicy.spawnHeight || robots[activeRobotKey].height;
    data.qpos[3] = 1;
    data.qpos[4] = data.qpos[5] = data.qpos[6] = 0;
    activePolicy.defaultPose.forEach((value, index) => { data.qpos[jointAddresses[index].qpos] = value; });
    data.qvel.fill(0);
    settleSpawnHeight();
  }
  if (activePolicy.mode === "bridgeMotion" && bridgeMotionClip) {
    const start = bridgeMotionFrame(bridgeMotionClip, 0);
    // 初始朝向对齐参考首帧：四段动作的首帧偏航差别很大（蒙古舞 10.8°、后空翻 8.4°、
    // 团身后空翻 -113°、霹雳舞 160°）。机器人若固定从单位姿态起步，策略开头要先追这个
    // 偏航差，霹雳舞/团身后空翻这种大角度就会表现为起步脚步乱、甚至摔倒。
    // ?clipalign=0 可关掉用于对比。
    if (clipAlignEnabled) {
      const [w, x, y, z] = start.quaternion;
      const norm = Math.hypot(w, x, y, z) || 1;
      data.qpos[3] = w / norm;
      data.qpos[4] = x / norm;
      data.qpos[5] = y / norm;
      data.qpos[6] = z / norm;
    }
    // 机器人站在原点，虚影按"第 0 帧 = 机器人当前位姿"平移。
    const clipRoot = start.rootPosition;
    referenceAnchor = [data.qpos[0] - clipRoot[0], data.qpos[1] - clipRoot[1], data.qpos[2] - clipRoot[2]];
  }
  data.ctrl.fill(0);
  simulation.command.fill(0);
  simulation.action.fill(0);
  simulation.actionPrevious?.fill(0);
  simulation.imuQueue = [];
  ballDrag = null;
  updateGoalDisplay();
  simulation.actionHistory = [];
  simulation.origoHistory = [];
  simulation.m1EduHistory.fill(0);
  simulation.bridgeHistory.fill(0);
  simulation.supermimicHistory = [];
  simulation.bridgeWalkFrames = [];
  simulation.firstSuperMimicObservation = [];
  simulation.firstSuperMimicGoal = [];
  policyRuntime.reset();
  telemetry.reset?.();
  robotDrag = null;
  dragArrow.visible = false;
  view.orbit.enabled = true;
  simulation.elapsed = 0;
  odometer = 0; odometerX = null; odometerY = null;
  simulationLifecycle.rebase();
  mujoco.mj_forward(model, data);
  updateRobot();
  // 重置会清掉 walkTarget / 里程 / 历史，上一条"已设定行走目标"就不成立了，必须换掉。
  if (notify) setNotice("已复位，站位、时间、里程都清零了。", false);
  if (activePolicy.mode === "supermimic" || activePolicy.mode === "bridgeMotion") updateReferenceScene(true);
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
  // Mini3 四动作：参考根位姿 + 21 个关节角直接驱动虚影。
  if (activePolicy?.mode === "bridgeMotion") {
    if (!bridgeMotionClip || !referenceData || !referenceGhost) {
      if (referenceGhost) referenceGhost.visible = false;
      return;
    }
    referenceGhost.visible = true;
    if (force || referenceRenderedFrame !== simulation.referenceFrame) {
      const frame = bridgeMotionFrame(bridgeMotionClip, simulation.referenceFrame);
      const anchor = referenceAnchor ?? [0, 0, 0];
      referenceData.qpos[0] = frame.rootPosition[0] + anchor[0];
      referenceData.qpos[1] = frame.rootPosition[1] + anchor[1];
      referenceData.qpos[2] = frame.rootPosition[2] + anchor[2];
      referenceData.qpos[3] = frame.quaternion[0];
      referenceData.qpos[4] = frame.quaternion[1];
      referenceData.qpos[5] = frame.quaternion[2];
      referenceData.qpos[6] = frame.quaternion[3];
      referenceData.qvel.fill(0);
      jointAddresses.forEach((address, index) => { referenceData.qpos[address.qpos] = frame.jointPosition[index]; });
      mujoco.mj_forward(model, referenceData);
      updateRobotFromData(referenceData, referenceBodyNodes);
      referenceRenderedFrame = simulation.referenceFrame;
    }
    $("motionClock").textContent = `${(simulation.referenceFrame / bridgeMotionClip.fps).toFixed(2)} s`;
    $("motionName").textContent = bridgeMotionClip.title;
    return;
  }
  if (activePolicy?.mode !== "supermimic" || !referenceClip || !referenceData || !referenceGhost) {
    if (referenceGhost) referenceGhost.visible = false;
    return;
  }
  if (force || referenceRenderedFrame !== simulation.referenceFrame) {
    const frame = motionFrame(referenceClip, simulation.referenceFrame);
    referenceData.qpos.set(frame.subarray(0, 7), 0);
    // 用与实体共用的锚点平移（含落地高度差与横向起点差），首帧与机器人重合。
    const anchor = referenceAnchor ?? [0, 0, 0];
    referenceData.qpos[0] += anchor[0];
    referenceData.qpos[1] += anchor[1];
    referenceData.qpos[2] += anchor[2];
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
  $("motionName").textContent = shortMotionTitle(referenceClip.title);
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
  // 第一人称下拖动是偏头，不能同时推机器人。
  const dragAllowed = () => cameraPreset !== "fpv";
  // 足球拖拽：按在球上时优先接管，避免和机器人拖拽/双击导航抢事件。
  const ballMesh = () => propNodes.get("soccer_ball") ?? null;
  const pickBall = (event) => {
    const mesh = ballMesh();
    if (!mesh || !ballAddress) return null;
    updatePointer(event);
    const hit = raycaster.intersectObject(mesh, true)[0];
    return hit ? hit.point.clone() : null;
  };
  const ballDragPlane = new THREE.Plane();
  const ballDragTarget = new THREE.Vector3();
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !data || cameraPreset === "fpv") return;
    const hit = pickBall(event);
    if (!hit) return;
    ballDrag = { pointerId: event.pointerId, point: hit.clone() };
    view.orbit.enabled = false;
    ballDragPlane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 0, 1), hit);
    canvas.setPointerCapture?.(event.pointerId);
    setNotice("拖动足球：松手即落位。", false);
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true });
  canvas.addEventListener("pointermove", (event) => {
    if (!ballDrag || event.pointerId !== ballDrag.pointerId) return;
    updatePointer(event);
    if (!raycaster.ray.intersectPlane(ballDragPlane, ballDragTarget)) return;
    ballDrag.point.copy(ballDragTarget);
    setBallPosition(ballDragTarget);
    event.stopPropagation();
  }, { capture: true });
  const endBallDrag = (event) => {
    if (!ballDrag || (event && event.pointerId !== ballDrag.pointerId)) return;
    ballDrag = null;
    view.orbit.enabled = true;
    if (event) canvas.releasePointerCapture?.(event.pointerId);
  };
  canvas.addEventListener("pointerup", endBallDrag, { capture: true });
  canvas.addEventListener("pointercancel", endBallDrag, { capture: true });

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
    if (event.button !== 0 || !data || !dragAllowed()) return;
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
    if (impulse.lengthSq() > .0025) setNotice("这是推它一下，不是搬运。倒了按顶栏「复位」。", false);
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
    if (userControls.walkTarget) userControls.recomputeCommand();
    const inferStart = performance.now();
    if (!await policyRuntime.step(isCurrent) || !isCurrent()) return;
    lastInferMs = performance.now() - inferStart;
    pushInferSample(lastInferMs);
    for (let index = 0; index < physicsStepsPerPolicy; index += 1) {
      policyRuntime.applyControl(index);
      mujoco.mj_step(model, data);
    }
    simulation.elapsed = data.time;
    osdStepCount += 1;
    // 拖拽中的球每拍钉在指针位置（pointermove 之间不会被重力拽下去）
    if (ballDrag && ballAddress) setBallPosition(ballDrag.point);
    // 草地滚动阻力：MuJoCo 在 condim=3 下没有滚动阻力，球会一直滚；
    // 这里对线速度与角速度同比例衰减，保证"滚"的形态不变、只是逐渐减速。
    if (ballAddress && FOOTBALL.ballRollResist > 0 && !ballDrag) {
      // actualPolicyDt = 一次策略周期（50 Hz 时 0.02 s）
      const decay = Math.max(0, 1 - FOOTBALL.ballRollResist * (actualPolicyDt || 0.02));
      const dof = ballAddress.dof;
      for (let axis = 0; axis < 6; axis += 1) data.qvel[dof + axis] *= decay;
    }
    checkGoal();
    if (activePolicy.mode === "supermimic") {
      simulation.referenceFrame += 1;
      if (simulation.referenceFrame >= referenceClip.frames) {
        reset({ notify: false });
        setNotice("参考动作播放完毕，已回到起点。");
      }
    }
    if (activePolicy.mode === "bridgeMotion" && bridgeMotionClip) {
      // 契约 boundary: clamp —— 播到末帧就保持，不回到起点。
      simulation.referenceFrame = Math.min(simulation.referenceFrame + 1, bridgeMotionClip.frames - 1);
    }
    if (data.qpos[2] < -0.2) {
      reset({ notify: false });
      setNotice("跑出场地了，已自动复位。");
    }
  },
  onError: (error) => {
    setStatus(`运行失败：${error.message}`, "error");
    setNotice(error.message, true);
  },  onStateChange: (running, reason) => {
    $("start").textContent = reason === "hidden" || reason === "suspended" ? "继续" : running ? "暂停" : "开始";
    // 恢复运行时必须把暂停文案撤掉，否则会出现"按钮是暂停、状态写着已暂停"的自相矛盾。
    if (running) setStatus("物理引擎已就绪", "ready");
    else if (reason === "hidden") setStatus("已自动暂停（回到本页会自动继续）", "ready");
  },
});

function startSimulation() {
  return simulationLifecycle.start();
}

let renderLoopActive = false, renderFrameHandle = null;
let lastFrameTs = null, lastFrameDelta = 1 / 60, fpsEma = 0, osdLastDraw = 0;
let osdStepCount = 0, osdLastSteps = 0, osdHzLastTs = 0;
function renderFrame(timestamp) {
  // 手柄轮询必须跟着渲染循环走：以前写在物理步里，一旦暂停（含切窗口导致的自动暂停）就完全停止轮询，
  // 于是切走再回来、或者重新插拔接收器，都识别不到设备。
  userControls.pollGamepad();
  const now = Number.isFinite(timestamp) ? timestamp : performance.now();
  lastFrameDelta = lastFrameTs === null ? 1 / 60 : Math.min(0.1, Math.max(0.001, (now - lastFrameTs) / 1000));
  if (lastFrameTs !== null && now > lastFrameTs) {
    const instant = 1000 / (now - lastFrameTs);
    fpsEma = fpsEma ? fpsEma * .9 + instant * .1 : instant;
  }
  lastFrameTs = now;
  if (qualityPreference === "auto") fpsGovernor.frame(now, sessionFloor);
  updateRobot();
  const rootBody = rootLinkNode(bodyNodes);
  if (rootBody) {
    if (odometerX !== null) odometer += Math.hypot(rootBody.position.x - odometerX, rootBody.position.y - odometerY);
    odometerX = rootBody.position.x; odometerY = rootBody.position.y;
  }
  if (rootBody && cameraPreset === "fpv") {
    const { yaw, pitch } = bodyOrientation([rootBody.quaternion.x, rootBody.quaternion.y, rootBody.quaternion.z, rootBody.quaternion.w]);
    const frame = updateFirstPersonCamera(firstPerson, {
      dt: lastFrameDelta,
      base: [rootBody.position.x, rootBody.position.y, rootBody.position.z],
      yaw,
      pitch,
      velocity: [data.qvel[0], data.qvel[1]],
      eyeHeight: firstPersonRig.eyeHeight,
      eyeForward: firstPersonRig.eyeForward,
      now,
    });
    view.camera.position.set(frame.position[0], frame.position[1], frame.position[2]);
    const target = lookTarget(frame, 2);
    view.camera.lookAt(target[0], target[1], target[2]);
    if (view.camera.fov !== FPV_FOV) {
      view.camera.fov = FPV_FOV;
      view.camera.updateProjectionMatrix();
    }
  } else if (rootBody && cameraFollowEnabled) followRobot(view.camera, view.orbit, rootBody.position, cameraFollowVerticalOffset);
  updateReferenceScene();
  // 暂停状态下也要能判进球（拖拽进网就该算分），所以放在渲染循环里而不是物理步里。
  checkGoal();
  // 阴影框跟着机器人走（光源与目标点每帧搬到它头上），否则走远了阴影会被裁掉/拉花。
  if (rootBody) view.followLight(rootBody.position);
  if (userControls.walkTarget) walkTargetMarker.scale.setScalar(1 + Math.sin(now * .005) * .08);
  telemetry.updateTelemetry();
  // 统一到同一个 100 ms 遥测节拍：之前时钟每帧、Hz/推理 250 ms、曲线 100 ms，
  // 截图取证时会出现"时钟 38 s 但物理时间 0.02 s"这种自相矛盾的组合。
  if (now - osdLastDraw > 100) {
    osdLastDraw = now;
    $("clock").textContent = `${simulation.elapsed.toFixed(2)} s`;
    $("osdFps").textContent = `${Math.round(fpsEma)} FPS`;
    // 实测策略步频：暂停或掉速时如实显示，而不是标称周期。
    const measuredHz = osdHzLastTs ? (osdStepCount - osdLastSteps) * 1000 / (now - osdHzLastTs) : 0;
    osdLastSteps = osdStepCount; osdHzLastTs = now;
    // 暂停时不显示 0 HZ（容易被读成卡顿）：直接写"暂停"，恢复后回到实时步频。
    const hzText = simulation.running ? `${Math.round(measuredHz)} HZ` : "暂停";
    $("osdHz").textContent = hzText;
    $("devHz").textContent = simulation.running ? `${Math.round(measuredHz)} Hz` : "暂停";
    $("devInferMs").textContent = `${inferPercentile(0.5).toFixed(1)} ms`;
    $("devInferMs").title = `推理 p50 ${inferPercentile(0.5).toFixed(2)} / p95 ${inferPercentile(0.95).toFixed(2)} ms（近 ${inferSamples.length} 次）`;
    // 收起态也保留关键摘要：控制=当前指令+高度，遥测=Hz/推理/接触。
    if (data) {
      $("libControlSummary").innerHTML = `vx <b>${simulation.command[0].toFixed(2)}</b> vy <b>${simulation.command[1].toFixed(2)}</b> ω <b>${simulation.command[2].toFixed(2)}</b> 高 <b>${data.qpos[2].toFixed(2)}m</b>`;
      $("libTelemetrySummary").innerHTML = `<b>${simulation.running ? `${Math.round(measuredHz)}Hz` : "暂停"}</b> 推理 <b>${inferPercentile(0.5).toFixed(1)}ms</b> 接触 <b>${data.ncon ?? 0}</b>`;
    }
    $("osdDist").textContent = `路程 ${odometer.toFixed(1)} m`;
    $("osdTier").textContent = effectiveTier().toUpperCase();
    $("inputMode").textContent = lastInput ? ({ keyboard: "键盘", touch: "触屏", mouse: "鼠标", pen: "触控笔", gamepad: "手柄" })[lastInput] || lastInput : "自动";
  }
  // 第一人称的机位由 lookAt 直接给定，OrbitControls 每帧 update 会把镜头
  // 重新对准 orbit.target（机器人），结果就是"从机器人身上往回看"。
  if (cameraPreset !== "fpv") view.orbit.update();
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

// 机器人下拉只留型号名（Roborigo / Bridge / M1 EDU），不再给每个选项挂 title：
// 悬停时弹出的"Roborigo · 21 DOF"对体验者只是干扰。
for (const [key, config] of Object.entries(robots)) {
  $("robotModel").add(new Option(config.label ?? config.name, key));
}
populatePolicies(activeRobotKey, activePolicyKey);
$("robotModel").onchange = () => loadSelection($("robotModel").value).catch((error) => setNotice(error.message, true));
$("policy").onchange = () => loadSelection(activeRobotKey, $("policy").value).catch((error) => setNotice(error.message, true));
$("motionClip").onchange = async () => {
  const trackingMode = activePolicy?.mode;
  if (selectionBusy || (trackingMode !== "supermimic" && trackingMode !== "bridgeMotion")) return;
  setSelectionBusy(true);
  try {
    await stopSimulation();
    if (trackingMode === "bridgeMotion") {
      setSelectionProgressStage("正在加载 Mini3 动作参考");
      await loadBridgeMotionClip(activePolicy, $("motionClip").value);
    } else {
      referenceClip = referenceCatalog.clips.find((clip) => clip.id === $("motionClip").value);
      if (!referenceClip) throw new Error("未找到所选 SuperMimic 动作轨迹");
    }
    syncMotionChips();
    reset({ notify: false });
  } catch (error) {
    setNotice(error.message || String(error), true);
  } finally {
    setSelectionBusy(false);
  }
};

async function requestSimulatorFullscreen() {
  if (document.fullscreenElement || !document.documentElement.requestFullscreen) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: "hide" });
  } catch {
    setNotice("这个浏览器没给全屏权限，页面里照常能用。", true);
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

// 折叠（库头上的 −/+）已移除：四个库在桌面端始终展开，移动端由底部 tab 切换。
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
    if (activeLib === "control") { $("wbCmdSlot").append($("cmdPanel")); $("cmdPanel").hidden = false; }
    if (activeLib === "telemetry") { $("wbTelemetrySlot").append($("monitorPanel")); $("monitorPanel").hidden = false; telemetry.drawActionChart(); }
  } else {
    $("scene").append($("cmdPanel"), $("monitorPanel"));
  }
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
  } else {
    renderDrawer();
  }
  syncSetupTabs();
  syncScenePresets();
}
for (const tab of document.querySelectorAll("#setupTabs [data-lib]")) {
  tab.onclick = () => { activeLib = activeLib === tab.dataset.lib ? null : tab.dataset.lib; renderDrawer(); syncSetupTabs(); };
}
libMedia.addEventListener("change", layoutLibs);
// 移动端点抽屉/tab 以外即收起。
document.addEventListener("pointerdown", (event) => {
  if (libMedia.matches || activeLib === null) return;
  if ($("setupDrawer").contains(event.target) || $("setupTabs").contains(event.target)) return;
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
    card.innerHTML = `<span class="swatch"><span class="tones">${tones}</span><img class="thumb" alt="" loading="lazy" decoding="async" src="${publicAsset(`previews/${activeRobotKey}/${skin.id}.png`)}" onerror="this.remove()"></span><span class="nm">${skin.title}</span>`;
    card.title = `${skin.title}（${skin.id}）`;
    card.onclick = () => setAppearance(skin.id);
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
  // "custom" 只是一个标记，真正要交给渲染的是导入的那份 JSON；
  // 直接传字符串会查不到皮肤 id，静默回落成默认皮肤（提示却说"已应用"）。
  applyAppearance(robot, currentAppearance());
  syncAppearanceCards();
}
buildAppearanceCards();

let cameraFollowEnabled = true;
let cameraPreset = "orbit";
let lastInferMs = 0;
// 单次采样抖动可达 3~4 倍，界面只报滑窗分位（保持 60 个样本）。
const inferSamples = [];
function pushInferSample(ms) {
  inferSamples.push(ms);
  if (inferSamples.length > 60) inferSamples.shift();
}
function inferPercentile(p) {
  if (!inferSamples.length) return 0;
  const sorted = [...inferSamples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}
// 按机器人包围盒算第一人称锚点：眼睛放头顶下方 6 cm、正面外侧 5 cm，
// 这样无论 Origo/Mini3/M1 都不会把镜头埋进躯干里。
function measureFirstPersonRig() {
  const box = new THREE.Box3().setFromObject(robot);
  const base = rootLinkNode(bodyNodes);
  if (box.isEmpty() || !base) return;
  const top = box.max.z - base.position.z;
  const halfDepth = Math.max(Math.abs(box.max.x - base.position.x), Math.abs(box.min.x - base.position.x));
  firstPersonRig = {
    eyeHeight: Math.max(0.12, top - EYE_DROP),
    eyeForward: Math.max(0.12, halfDepth + EYE_CLEARANCE),
  };
}

function resetView() {
  const config = robots[activeRobotKey];
  view.camera.position.fromArray(config.camera);
  view.orbit.target.set(0, 0, config.target);
  const rootBody = rootLinkNode(bodyNodes);
  if (rootBody) cameraFollowVerticalOffset = view.orbit.target.z - rootBody.position.z;
  view.orbit.update();
}
$("hudResetView").onclick = () => { resetView(); setNotice("镜头已对回机器人。", false); };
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
  if (cameraPreset === "fpv") {
    // 第一人称用更宽的视场（42° 像望远镜）；退出时还原。
    firstPersonUserFov ??= view.camera.fov;
    resetFirstPersonCamera(firstPerson);
    measureFirstPersonRig();
    setNotice("第一人称：拖动画面转头，松手 1.2 秒后自动回正。", false);
  } else if (firstPersonUserFov !== null) {
    view.camera.fov = firstPersonUserFov;
    view.camera.updateProjectionMatrix();
    firstPersonUserFov = null;
  }
  if (cameraPreset === "orbit" || cameraPreset === "spin") resetView();
};

// 第一人称下拖动画面 = 偏头；不能用它拖动机器人（会变成"直视自己"）。
view.renderer.domElement.addEventListener("pointermove", (event) => {
  if (cameraPreset !== "fpv" || !event.buttons) return;
  lookBy(firstPerson, event.movementX || 0, event.movementY || 0, 0.0032, performance.now());
});
$("hudFullscreen").onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else void requestSimulatorFullscreen();
};
$("hudScreenshot").onclick = () => {
  view.renderer.render(view.scene, view.camera);
  const link = document.createElement("a");
  link.download = `zeroth-simulator-${Date.now()}.png`;
  link.href = view.renderer.domElement.toDataURL("image/png");
  link.click();
  setNotice("截图已保存。");
};
$("topManual").onclick = () => onboarding.open();
// 遥测「复制」已移除：桌面端不需要导出状态 JSON 的入口。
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

// 「隐藏界面」整条功能已移除（按钮、C 键、显示按钮、URL 参数）。
if (new URLSearchParams(location.search).get("hud") === "0") {
  const url = new URL(location.href);
  url.searchParams.delete("hud");
  history.replaceState(null, "", url);
}


document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (userControls.walkTarget) { userControls.clearWalkTarget(); userControls.recomputeCommand(); setNotice("目标已取消。", false); }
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
    measureFirstPersonRig();
    // 换机器人后外观缩略图要跟着换（同一个皮肤在不同机身上长得不一样）。
    buildAppearanceCards();
    if (import.meta.env.DEV) {
      window.__simulatorDebug = {
        // 地形/安全带等场景几何的检查口（只读，供调试与评审用）
        sceneInfo: () => {
          const out = [];
          view.scene.traverse((node) => {
            if (!node.isMesh || !node.geometry?.boundingBox) node.geometry?.computeBoundingBox?.();
            if (!node.isMesh) return;
            const box = node.geometry.boundingBox;
            if (!box) return;
            out.push({
              type: node.geometry.type,
              color: node.material?.color?.getHexString?.() ?? null,
              z: Number(node.position.z.toFixed(4)),
              size: [Number((box.max.x - box.min.x).toFixed(2)), Number((box.max.y - box.min.y).toFixed(2))],
            });
          });
          return out.filter((item) => item.type === "ShapeGeometry" || item.type === "PlaneGeometry");
        },
        scenePointToClient: (x, y) => {
          const point = new THREE.Vector3(x, y, -.002).project(view.camera);
          const bounds = view.renderer.domElement.getBoundingClientRect();
          return { x: bounds.left + (point.x + 1) * bounds.width / 2, y: bounds.top + (1 - point.y) * bounds.height / 2, depth: point.z };
        },
        // 手柄诊断（仅 dev）：浏览器实际看到的手柄、映射、摇杆值
        gamepadInfo: () => userControls.gamepadInfo?.() ?? null,
        // 取景（仅 dev）：拍照核对形制用，直接摆相机与轨道中心。
        setCamera: ({ position, target, fov } = {}) => {
          // 关掉"机器人居中"跟随，否则每帧会把 orbit.target 拉回机器人，取景摆不住
          cameraFollowEnabled = false;
          if (fov) {
            view.camera.fov = fov;
            view.camera.updateProjectionMatrix();
          }
          if (position) view.camera.position.set(position[0], position[1], position[2]);
          if (target) {
            view.orbit.target.set(target[0], target[1], target[2]);
            simulation.walkTarget = null;
          }
          if (position) {
            view.camera.position.set(position[0], position[1], position[2]);
            view.orbit.update();
          }
          view.orbit.update();
          return { position: view.camera.position.toArray(), target: view.orbit.target.toArray() };
        },
        // 虚影诊断（仅 dev）：偏移、参考根高、虚影与实体各自的接触高度。
        ghostInfo: () => {
          if (!referenceData) return null;
          const lowest = (target) => {
            let min = Infinity;
            for (let geom = 0; geom < model.ngeom; geom += 1) {
              if (model.geom_bodyid[geom] === 0) continue;
              min = Math.min(min, target.geom_xpos[geom * 3 + 2]);
            }
            return Number.isFinite(min) ? Number(min.toFixed(3)) : null;
          };
          return {
            mode: activePolicy?.mode,
            anchor: referenceAnchor === null ? null : referenceAnchor.map((v) => Number(v.toFixed(3))),
            ghostRootZ: Number(referenceData.qpos[2].toFixed(3)),
            ghostLowest: lowest(referenceData),
            robotRootZ: Number(data.qpos[2].toFixed(3)),
            robotLowest: lowest(data),
            frame: simulation.referenceFrame,
          };
        },
        // 参考姿态归一化开关（仅 dev）：true 表示用 q0^-1 · q。
        setOrientationNormalize: (enabled) => {
          bridgeMotionNormalizeOrientation = Boolean(enabled);
          if (bridgeMotionClipRaw) {
            const base = referenceAlignMode === "rotate" ? rotateMotionToZeroYaw(bridgeMotionClipRaw) : bridgeMotionClipRaw;
            bridgeMotionClip = enabled ? normalizeMotionOrientation(base) : base;
          }
          return { normalized: bridgeMotionNormalizeOrientation };
        },
        // 参数扫描钩子（仅 dev）：力矩上限倍率、地面摩擦。用于排查 breaking/backtuck 的失败原因。
        setEffortScale: (scale) => {
          if (!activePolicy) return null;
          activePolicy._effortBase ??= Array.from(activePolicy.effort);
          activePolicy.effort = activePolicy._effortBase.map((value) => value * scale);
          return { scale, max: Math.max(...activePolicy.effort) };
        },
        setGroundFriction: (friction) => {
          let count = 0;
          for (let geom = 0; geom < model.ngeom; geom += 1) {
            if (model.geom_bodyid[geom] !== 0) continue;
            model.geom_friction[geom * 3] = friction;
            count += 1;
          }
          return { friction, geoms: count };
        },
        // 运行开关（仅 dev）：验收脚本点按钮会被 busy/焦点影响，直接调内部函数更稳。
        startRun: () => { startSimulation(); return { running: simulation.running }; },
        stopRun: async () => { await stopSimulation(); return { running: simulation.running }; },
        // 时延工况开关（仅 dev）：用于 A/B 对比无时延 / 固定时延（IMU 20 ms + 电机 8 ms）。
        setDelay: (imuTicks, motorSteps) => {
          if (!activePolicy) return null;
          activePolicy.imuDelayTicks = imuTicks;
          activePolicy.motorDelaySteps = motorSteps;
          return { imuDelayTicks: activePolicy.imuDelayTicks, motorDelaySteps: activePolicy.motorDelaySteps };
        },
        // 通用 ONNX 探针（仅 dev）：加载任意模型包，按 fixture 逐拍喂数据，
        // 与 expected 比对。用来判断外部交付的模型能否接进当前 runtime。
        probeOnnx: async (spec) => {
          const session = await ort.InferenceSession.create(spec.modelUrl, { executionProviders: ["wasm"] });
          const started = performance.now();
          const fixture = await (await fetch(spec.fixtureUrl)).json();
          const outputs = [];
          let maxDiff = 0;
          const perTick = [];
          for (let tick = 0; tick < spec.expected.rows; tick += 1) {
            const feeds = {};
            for (const tensor of spec.tensors) {
              const flat = fixture[tensor.key].slice(tick * tensor.width, (tick + 1) * tensor.width);
              feeds[tensor.name] = new ort.Tensor("float32", Float32Array.from(flat), [1, tensor.width]);
            }
            const result = await session.run(feeds);
            Object.values(feeds).forEach((tensor) => tensor.dispose());
            const name = session.outputNames[0];
            const values = Array.from(result[name].data);
            Object.values(result).forEach((tensor) => tensor.dispose());
            const expected = fixture[spec.expected.key].slice(tick * spec.expected.width, (tick + 1) * spec.expected.width);
            // 契约里 expected 是 joint_position_target = offset + scale * raw_action，
            // 模型输出的是 raw_action，所以比对前要先做一次仿射变换。
            const scale = spec.expectedTransform?.scale ?? 1;
            const offset = spec.expectedTransform?.offset ?? null;
            const diff = Math.max(...expected.map((value, index) => {
              const raw = values[index] ?? 0;
              const actual = offset ? offset[index] + scale * raw : raw;
              return Math.abs(actual - value);
            }));
            maxDiff = Math.max(maxDiff, diff);
            perTick.push(Number(diff.toFixed(6)));
            if (tick === 0) outputs.push(values.slice(0, 6).map((value) => Number(value.toFixed(4))));
          }
          return {
            inputs: session.inputNames,
            outputs: session.outputNames,
            ticks: spec.expected.rows,
            maxDiff,
            perTick,
            firstOutputSample: outputs[0],
            elapsedMs: Math.round(performance.now() - started),
          };
        },
        // Mini3 Walk 的离线对照自检：用 walk_alignment.json 的参考输入跑一次会话，
        // 与 expected_actions / expected_target_physical_rad 比对。
        bridgeWalkSelfTest: async () => {
          const session = policySession;
          if (!session) return { ok: false, reason: "no session" };
          if (activePolicy?.mode !== "bridgeWalk") return { ok: false, reason: `active mode is ${activePolicy?.mode}` };
          const input = bridgeWalkReferenceInput();
          const feeds = { [session.inputNames[0]]: new ort.Tensor("float32", input, [1, input.length]) };
          const output = await session.run(feeds);
          const actions = Array.from(output[session.outputNames[0]].data);
          Object.values(feeds).forEach((tensor) => tensor.dispose());
          Object.values(output).forEach((tensor) => tensor.dispose());
          const expected = BRIDGE_WALK_REFERENCE.expectedActionsModelOrder;
          const maxActionDiff = Math.max(...expected.map((value, index) => Math.abs(actions[index] - value)));
          const simAction = fromBridgeWalkPolicyOrder(actions);
          const targets = Array.from(simAction).map((value, index) => BRIDGE_WALK_DEFAULT_POSE[index] + BRIDGE_WALK_ACTION_SCALE * value);
          // 期望值是图纸物理序，targets 是仿真器关节序，先换序再比
          const maxTargetDiff = Math.max(...BRIDGE_WALK_REFERENCE.expectedTargetPhysicalRad
            .map((value, physicalIndex) => Math.abs(targets[BRIDGE_WALK_PHYSICAL_TO_SIM[physicalIndex]] - value)));
          return {
            ok: maxActionDiff < BRIDGE_WALK_REFERENCE.tolerance * 100 && maxTargetDiff < BRIDGE_WALK_REFERENCE.tolerance * 100,
            maxActionDiff,
            maxTargetDiff,
            inputLength: input.length,
            actionLength: actions.length,
          };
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
        // 相机与根连杆的世界位姿：第一人称取位、跟随逻辑调试用。
        cameraState: () => {
          const base = rootLinkNode(bodyNodes);
          return {
            preset: cameraPreset,
            position: view.camera.position.toArray().map((value) => Number(value.toFixed(3))),
            base: base ? {
              position: base.position.toArray().map((value) => Number(value.toFixed(3))),
              quaternion: base.quaternion.toArray().map((value) => Number(value.toFixed(3))),
            } : null,
            robotBox: (() => {
              const box = new THREE.Box3().setFromObject(robot);
              return box.isEmpty() ? null : { min: box.min.toArray().map((v) => Number(v.toFixed(3))), max: box.max.toArray().map((v) => Number(v.toFixed(3))) };
            })(),
          };
        },
        applyTerrain: () => applyTerrain(),
        setTerrain: (kind, elements) => { terrainState.kind = kind; terrainState.elements = elements; },
        // 踢球（仅 dev）：直接给足球一个初速度，用来量滚动距离/阻尼是否接近真实。
        kickBall: ({ vx = 0, vy = 0, vz = 0, wx = 0, wy = 0, wz = 0 } = {}) => {
          if (!ballAddress || !data) return null;
          data.qvel[ballAddress.dof] = vx;
          data.qvel[ballAddress.dof + 1] = vy;
          data.qvel[ballAddress.dof + 2] = vz;
          data.qvel[ballAddress.dof + 3] = wx;
          data.qvel[ballAddress.dof + 4] = wy;
          data.qvel[ballAddress.dof + 5] = wz;
          mujoco.mj_forward(model, data);
          return Array.from(data.qvel.slice(ballAddress.dof, ballAddress.dof + 6));
        },
        // 球速（线速度模长）
        ballSpeed: () => {
          if (!ballAddress || !data) return null;
          const v = data.qvel;
          return Math.hypot(v[ballAddress.dof], v[ballAddress.dof + 1], v[ballAddress.dof + 2]);
        },
        ball: () => {
          if (!model || !data) return null;
          try {
            const id = model.body("soccer_ball").id;
            return Array.from(data.xpos.slice(id * 3, id * 3 + 3));
          } catch {
            return null;
          }
        },
        // 接触情况：初始姿态是否踩穿地面、有几个接触点，靠它量"初始化卡脚"。
        contacts: () => {
          if (!data) return null;
          let deepest = 0;
          try {
            for (let index = 0; index < data.ncon; index += 1) {
              // MjContactVec 是索引容器：优先 get(i)，退回归属数组写法。
              const contact = typeof data.contact.get === "function" ? data.contact.get(index) : data.contact[index];
              const distance = contact?.dist ?? 0;
              if (distance < deepest) deepest = distance;
            }
          } catch { /* 绑定版本差异时忽略，只表头数据 */ }
          return { ncon: data.ncon, deepest, base: Array.from(data.qpos.slice(0, 3)), quat: Array.from(data.qpos.slice(3, 7)), baseVelocity: Array.from(data.qvel.slice(0, 3)), time: data.time };
        },
        heap: () => ({ js: performance.memory?.usedJSHeapSize ?? null, ncon: data?.ncon ?? 0 }),
        // 渲染开销快照：drawcall / 三角形 / 贴图 / 几何体 / 着色器程序
        renderInfo: () => {
          const info = view.renderer.info;
          return {
            frame: info.render.frame,
            calls: info.render.calls,
            triangles: info.render.triangles,
            geometries: info.memory.geometries,
            textures: info.memory.textures,
            programs: info.programs?.length ?? null,
          };
        },
        policyState: () => ({ key: activePolicyKey, quat: Array.from(data.qpos.slice(3, 7)), mode: activePolicy.mode, input: activePolicy.inputSize, goalInput: activePolicy.goalSize || 0, output: simulation.action.length, base: Array.from(data.qpos.slice(0, 3)), q: jointAddresses.map(a => data.qpos[a.qpos]), command: [...simulation.command], actions: [...simulation.action], firstAction: simulation.actionHistory[0] || [], obs: Array.from(policyRuntime.diagnostics().observation), goal: Array.from(policyRuntime.diagnostics().goal), firstObs: simulation.firstSuperMimicObservation, firstGoal: simulation.firstSuperMimicGoal, obsSize: policyRuntime.diagnostics().observation.length, goalSize: policyRuntime.diagnostics().goal.length, motion: referenceClip?.id || null, frame: simulation.referenceFrame, elapsed: simulation.elapsed, comparison: $("scene").classList.contains("comparison-active"), walkTarget: userControls.walkTarget ? { ...userControls.walkTarget } : null }),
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
      setStatus("物理引擎已就绪", "ready");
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
  setNotice("引导看完了。想再翻一遍，点顶栏「操作说明」。");
});

function syncFullscreenButtons() {
  const active = Boolean(document.fullscreenElement);
  // 工具菜单已删除，全屏只剩右上角那个图标，不再有隐藏/显示菜单项。
  // HUD 里的全屏按钮是同一个开关：图标/提示随状态切换，再点一次即退出。
  const hudFullscreen = $("hudFullscreen");
  const label = active ? "退出全屏" : "全屏显示";
  hudFullscreen.title = label;
  hudFullscreen.setAttribute("aria-label", label);
  hudFullscreen.setAttribute("aria-pressed", String(active));
  hudFullscreen.textContent = active ? "⤡" : "⛶";
}

document.addEventListener("fullscreenchange", syncFullscreenButtons);
syncFullscreenButtons();
// 全屏只剩右上角那个 ⛶ 图标（#hudFullscreen），工具菜单已删除。
