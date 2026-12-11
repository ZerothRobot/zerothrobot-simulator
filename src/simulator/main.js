import loadMujoco from "@mujoco/mujoco";
import * as ort from "onnxruntime-web/wasm";
import ortMjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import * as THREE from "three";
// 界面字体全部自托管，声明在 src/simulator/fonts.css（由 style.css 引入）：
// Doto（点阵）做拉丁展示标题，缝合像素做其余全部文字（12px 比例正文、12px 等宽读数与标签、
// 10px 比例的 20 / 30px 小标题），Noto Sans SC 只在像素体缺字时兜底。
// 不要在这里 import @fontsource/*：那会在 fonts.css 之外把同样的拉丁字面再声明一遍，
// 线上实测两套都会被下载（/assets 一份、/fonts 一份），白多 8 个请求、约 180 KB。

import { createModuleUrl, createWasmUrl, fetchBinary } from "../shared/binary.js";
import { prefetchAsset, purgeOldAssetCaches } from "../shared/asset-cache.js";
import { declareAsset, loadAssetSizes, packageFiles } from "../shared/asset-sizes.js";
import { readPreference, writePreference } from "../shared/storage.js";
import { vector } from "../shared/mjcf.js";
import { createScene } from "./scene.js";
import { createPhysicsLens } from "./physics-lens.js";
import {
  arrowMaxFor, DRAG_ARROW_LIMIT, DRAG_FORCE_PER_WEIGHT, DRAG_MAX_SPEED, DRAG_TILT_FULL, DRAG_TILT_TAPER, dragForce, dragRatio, leverLimitFor, MIN_LEVER, pointVelocity, robotWeight, SHOVE_COOLDOWN, SHOVE_COUPLE, SHOVE_SECONDS, SHOVE_TORQUE_IMPULSE, shoveForce, stabilityGuard, wrenchAt,
} from "./drag-force.js";
import { createFallTracker } from "./fall.js";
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
import { createDemo } from "./demo.js";
import { createChallenges } from "./challenges.js";
import { createSound } from "./sound.js";
import { createCelebrate } from "./ui/celebrate.js";
import { createFeedback } from "./ui/feedback.js";
import { createRail } from "./ui/rail.js";
import { createChrome } from "./ui/chrome.js";
import { assertSimulatorCatalog } from "./catalog-validation.js";
import { createPolicyRuntime } from "./policy-runtime.js";
import { M1_TRACK_OBSERVATION_SIZE, m1TrackSpawn, parseM1Motion } from "./m1-tracking.js";
import { createMlpSession, isKnownMlpPolicy } from "./mlp-policy.js";
import { RoboRigoPolicy } from "./rl-jax-policy.js";
import { createTelemetry } from "./telemetry.js";
import { terrainXml } from "./physics-xml.js";
import { inlinePhysicsMeshes } from "./physics-inline.js";
import { createUserControls } from "./user-controls.js";
import { APPEARANCE_SKINS, applyAppearance, buildRobot, DEFAULT_APPEARANCE, disposeRobot, FINISH_LABELS, robotPackage } from "./robot-assets.js";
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
import { isEnglish, onLangChange, otherLangLabel, setLang, tr, translateDom } from "./i18n.js";
// note 是训练 / 选型工程记录，界面上不显示（见 ui/rail.js 的注释），不进字典。
// i18n-ignore-prop: note
// 皮肤名来自 appearances.json（数据不是源码）：tr(skin.title) 的键在那个文件的 title 字段里，
// 覆盖测试按这条声明去核对字典有没有漏。
// i18n-data-keys: appearances.json title

// 英文态：index.html 的静态文本没有 tr() 可包，启动时按原文查一次表（中文态直接跳过），
// 并挂上翻译层的 MutationObserver。要早于任何读 DOM 文本的代码：场景预设卡片的 textContent 会被下面读走。
translateDom();

// ONNX Runtime 的 WASM 预压缩为 .gz，启动时解压为 Blob URL。
ort.env.wasm.wasmPaths = { mjs: ortMjsUrl };

let activeRobotKey = "m1Edu", activePolicyKey = robots.m1Edu.defaultPolicy, selectionBusy = false;
// 选中的机器人与策略写进 URL。换机型 / 换场景在原地重建（先释放旧模型再建新的，见 releasePhysicsState），
// 不再整页重载：重载会重播启动屏、丢掉正在看的东西，割裂感很重。MuJoCo 的 WASM 堆上限 2 GB 且不会回收，
// 万一多次切换后碎片化让原地重建失败（Cannot enlarge memory），loadSelection 的 catch 会退回整页重载。
{
  const robotParam = new URLSearchParams(location.search).get("robot");
  if (robotParam && robots[robotParam]) {
    const policyParam = new URLSearchParams(location.search).get("policy");
    const candidate = policyParam && policies[policyParam];
    activeRobotKey = robotParam;
    activePolicyKey = candidate && candidate.robot === robotParam ? policyParam : robots[robotParam].defaultPolicy;
  }
}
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
let demo = null; // 自主演示：接口要等 data/view 就绪后才建，这里先占位
const onboarding = createOnboarding({ getDemo: () => demo });
const simulation = {
  running: false,
  elapsed: 0,
  action: new Float32Array(21),
  actionHistory: [],
  command: [0, 0, 0],
  origoHistory: [],
  m1EduHistory: new Float32Array(M1_EDU_HISTORY_LENGTH * M1_EDU_OBSERVATION_SIZE),
  // M1 动作跟踪的 10 帧观测历史（每帧 60 维）
  m1TrackHistory: new Float32Array(M1_TRACK_OBSERVATION_SIZE),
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
let mujoco, model, data, referenceData, policySession, rlJaxPolicy, activePolicy, jointAddresses, actuatorAddresses, baseSceneXml, baseSceneMeshes, activeScenePath, robotVfs, terrainSlotSet;
// 上一次成功编译进物理模型的地形快照；切换失败时用它回退。
let lastAppliedTerrain = null;
const policySessionCache = new Map();
const rlJaxPolicyCache = new Map();
let referenceClip, referenceCatalog, referenceCatalogPath, referenceRenderedFrame = -1, referenceGhost;
// Mini3 四动作（v1.1）的参考动作；与 supermimic 的 referenceClip 分开存。
let bridgeMotionClip = null;
// M1 动作跟踪的参考动作
let m1TrackClip = null;
// 左上角「参考动作」铭牌要显示中文动作名，资产里的 title 是源文件名，所以单独记一份。
let m1TrackTitle = "";
let bridgeMotionTitle = "";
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

// 可玩性层：音效 / 进球反馈 / 挑战 / 仿真速度。
const sound = createSound();
const celebrate = createCelebrate({ $ });
const SIM_SPEEDS = [1, 0.5, 0.25];
let simSpeed = 1;
let lastBallSpeed = 0;
const challenges = createChallenges({
  $,
  sound,
  celebrate,
  shows: policies.bridgeMotion?.motions ?? [],
  hooks: {
    // 开跑前：关引导、停演示、收抽屉、切到球场、复位、保证仿真在跑。
    async prepare(spec) {
      onboarding.dismiss();
      if (demo?.running) demo.stop("challenge");
      // 手机上抽屉会盖住半个舞台（追踪条、结算卡都要落在舞台上）：开挑战先收起来。
      if (activeLib !== null) { activeLib = null; renderDrawer(); syncSetupTabs(); }
      // 这一关要的机型与策略：
      //   推倒再起身只有 Roborigo 做得到（它的策略带起身，拖拽也允许推倒）；
      //   进球类要靠速度指令推进——动作跟踪策略的指令限幅是 0，键鼠 / 摇杆 / 双击都推不动它，不切回来这一关根本没法打。
      const needOrigo = spec?.kind === "stand-ups";
      const robotKey = needOrigo ? "origo" : activeRobotKey;
      const needVelocity = !needOrigo && activePolicy?.taskType !== "velocity";
      const policyKey = needOrigo || needVelocity ? robots[robotKey].defaultPolicy : activePolicyKey;
      let switchedToVelocity = false;
      if (robotKey !== activeRobotKey || policyKey !== activePolicyKey) {
        if (selectionBusy) return false; // 另一次切换还在进行：等它结束再开这一关
        const before = activePolicyKey;
        // keepChallenge：这次切换是为了开这一关，不能把刚起的挑战作废。原地重建，不重载页面。
        try {
          await loadSelection(robotKey, policyKey, { keepChallenge: true });
        } catch {
          return false;
        }
        switchedToVelocity = needVelocity && activePolicyKey !== before;
      }
      if (terrainState.kind !== "football") {
        terrainState.kind = "football";
        syncScenePresets();
        await applyTerrain();
      }
      reset({ notify: false });
      if (!simulation.running) startSimulation();
      if (switchedToVelocity) setNotice(tr("这一关要靠速度指令推进，已切回「{0}」。", activePolicy?.label ?? tr("速度跟踪")));
      return Boolean(model && data);
    },
    playShow: (motionId) => playShow(motionId),
  },
});
// 「表演」标题里的机型名跟着机型轨走，界面上不要出现第二个名字。
const showRobotNote = $("showRobotNote");
if (showRobotNote) showRobotNote.textContent = tr("{0} · 换机型会重新构建场景", robots.bridge.label);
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
// 相机跟随的低通状态：场地要稳，相机只跟"机器人往哪走"，不跟步态里骨盆的左右晃与上下起伏
// （1:1 咬住根位置时，迈一步整片场地就跟着晃一下）。状态为空时直接对齐，不会从旧位置滑过来。
const cameraFollow = { x: NaN, y: NaN, z: NaN, ts: NaN, now: 0, tau: 0.2 };
function invalidateCameraFollow() {
  cameraFollow.x = cameraFollow.y = cameraFollow.z = cameraFollow.ts = NaN;
}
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


const {
  setStatus, setNotice, setBootStage, updateBootDownload,
  showSelectionProgress, setSelectionProgressStage, updateSelectionDownload,
  finishSelectionProgress, hideSelectionProgress,
} = createFeedback({ $ });

// 预登记一个下载：先按体积清单告诉进度条这个文件真实会传多少字节，再返回逐块回调。
// 这样总量从第一个字节起就是整包的真实传输量，不会"下完一个文件总量又变大"。
const trackDownload = (key, path) => {
  updateSelectionDownload(key, declareAsset(path));
  return (progress) => updateSelectionDownload(key, progress);
};

// 引导要等策略真正就绪才开：现在场景先出、策略在后台下载，
// 这时开引导，第 2/4/5 步讲的策略胶囊与遥控还点不动，和实际对不上。
let policyReadyResolve = null;
const policyReady = new Promise((resolve) => { policyReadyResolve = resolve; });

async function revealScene() {
  const boot = $("bootScreen");
  boot.classList.add("generating");
  await playSceneGeneration($("sceneGeneration"));
  boot.classList.add("reveal");
  // 最多等 25 s：策略卡住时也照常开引导，别把首次访问的说明弄丢。
  Promise.race([policyReady, new Promise((resolve) => setTimeout(resolve, 25000))])
    .then(() => onboarding.startIfFirstVisit());
}


function showFatalError(error) {
  console.error(error);
  const boot = $("bootScreen");
  if (boot) {
    boot.classList.remove("reveal");
    boot.classList.remove("generating");
    boot.innerHTML = `<div class="boot-terminal"><div class="boot-titlebar" aria-hidden="true"><span class="boot-window-controls"><i></i><i></i><i></i></span><span class="boot-window-title">Simulator — zsh</span></div><div class="boot-terminal-body"><div class="boot-mark">ZEROTH ROBOT / SIMULATOR</div><strong>${tr("仿真器无法启动")}</strong><span id="bootError" class="boot-error-message"></span><span id="bootErrorHint"></span><button class="boot-retry" type="button" data-retry>${tr("重新加载")}</button></div></div>`;
    boot.querySelector("#bootError").textContent = String(error?.message || error);
    boot.querySelector("#bootErrorHint").textContent = classifySimulatorError(error).hint;
    boot.querySelector("[data-retry]").addEventListener("click", () => location.reload());
  }
  setStatus(tr("仿真器无法启动"), "error");
}

const TIER_LABELS = { full: tr("完整"), balanced: tr("均衡"), light: tr("轻量") };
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
  // 机器人材质显式挂着环境贴图（工艺反射强度靠它生效），切档后要跟着换：
  // 有贴图 → 金属反射回来；轻量档 → 贴图摘掉、金属度压回漆面区间，机身不会发黑。
  if (robot.children.length) applyAppearance(robot, currentAppearance(), { environment: view.environment() });
  updateQualityBadge();
}

const fpsGovernor = createFpsGovernor({
  onDowngrade: (next, fps) => {
    sessionFloor = next;
    applyEffectiveQuality();
    // 画质选择器桌面端在右侧「场景」面板，窄屏收进右上角「更多」——文案要说真实位置。
    setNotice(tr("帧率偏低（约 {0} fps），已切到「{1}」画质；可在{2}改回来。", Math.round(fps), TIER_LABELS[next], libMedia.matches ? tr("右侧「场景」面板") : tr("右上角「更多」")));
  },
});

$("qualitySelect").onchange = () => {
  qualityPreference = $("qualitySelect").value;
  writePreference(QUALITY_PREFERENCE_KEY, qualityPreference);
  if (qualityPreference === "auto") sessionFloor = autoTier;
  applyEffectiveQuality();
  setNotice(qualityPreference === "auto"
    ? tr("画质改为自动，当前「{0}」。", TIER_LABELS[effectiveTier()])
    : tr("画质已固定为「{0}」。", TIER_LABELS[qualityPreference]));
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
  setStatus(tr("渲染上下文已丢失，请刷新页面"), "error");
  setNotice(tr("WebGL 上下文已丢失（常因显存不足或驱动重置）。请刷新页面；若反复出现，把画质设为「轻量」。 (WebGL context lost. Reload; set quality to Light if it recurs.)"), true);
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
const dragArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 0, 0xff5a1f, .13, .07);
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
  referenceClip, get bridgeMotionClip() { return bridgeMotionClip; }, get m1TrackClip() { return m1TrackClip; },
  terrainSlotSet, selectionBusy,
});
const policyRuntime = createPolicyRuntime({ ort, THREE, getContext: getRuntimeContext });
const telemetry = createTelemetry({ $, getContext: getRuntimeContext });
const userControls = createUserControls({
    onGamepadActivity: () => noteInputSource("gamepad"),
  $, THREE, terrainState, TERRAIN_AREA, getContext: getRuntimeContext,
  setNotice, startSimulation, updatePointer, raycaster, view, robot, walkTargetMarker, terrainVisual,
});
let robotDrag = null;
// 拖拽 = 持续施力（参考 highlanders 的 drag to apply force），不是松手时踢一脚速度。
// 换算都在 drag-force.js（纯函数，Node 里可测）：
//   · 力按体重归一，最大外力 = forcePerWeight × 体重；forcePerWeight 按机器人标定（config.js 的 robots[x].drag），
//     origo 走默认值，其余机器人按它能承受的扰动单独给。
//   · 速度限幅：抓取点沿拖拽方向接近 maxSpeed 时不再施力，否则持续施力会把机器人拽飞出场地；
//     maxSpeed 同样按机器人标定（轻的小机器人步幅小、恢复慢，用更低的限速才不会被一拽就倒）。
//   · 箭头最大长度跟机身高度成比例（封顶沿用旧值 DRAG_ARROW_LIMIT），小机器人不会被长箭头淹没。
const dragState = {
  weight: 0, arrowMax: DRAG_ARROW_LIMIT, forcePerWeight: DRAG_FORCE_PER_WEIGHT, maxSpeed: DRAG_MAX_SPEED,
  stabilize: false, fallenForcePerWeight: DRAG_FORCE_PER_WEIGHT,
  tiltFull: DRAG_TILT_FULL, tiltTaper: DRAG_TILT_TAPER, leverLimit: MIN_LEVER,
  rootBody: 0, rootBodyOf: -1, appliedBody: -1, appliedForce: 0, guardMode: 0, limited: false,
  shove: false, // 该机型能不能被"猛拽推倒"（config.js 的 robots[x].drag.shove）
};
const dragForceOut = { x: 0, y: 0, z: 0, ratio: 0, limiter: 1 };
const dragForceDirection = new THREE.Vector3(1, 0, 0);
const dragCom = { x: 0, y: 0, z: 0 };
const dragPointVelocity = { x: 0, y: 0, z: 0 };
const dragWrench = new Float64Array(6);
const dragGrabPoint = new THREE.Vector3();
let dragReadout = null;
let updateDragUi = null; // installRobotDrag 里赋值：箭头 + 读数跟着被抓零件走

// ── 猛拽 = 推倒 ─────────────────────────────────────────────────────────────────
// 推倒冲量：一个短促的力偶——抓取点正向推、脚下反向推，净平动为零，只留"绕脚"的力矩。
// 机器人于是原地倒下（而不是被拽飞），落地后由策略自己站起来。
const shove = {
  active: false,
  until: 0, // 仿真时间：到点就收
  cooldownUntil: 0,
  bodyId: -1, // 被抓连杆（力作用在它的抓取点上）
  rootBody: -1, // 根连杆（反向力作用在它脚下）
  object: null, // 被抓零件的渲染节点：作用点跟着它走
  local: new THREE.Vector3(),
  direction: new THREE.Vector3(1, 0, 0),
  force: 0, // N
  couple: SHOVE_COUPLE,
  seconds: SHOVE_SECONDS,
  torqueImpulse: SHOVE_TORQUE_IMPULSE,
};
const shovePoint = new THREE.Vector3();
const shoveGround = new THREE.Vector3();
const shoveForceVec = { x: 0, y: 0, z: 0 };
const shoveWrench = new Float64Array(6);
const shoveCounter = new Float64Array(6);
const fall = createFallTracker();
let fallHudTimer = 0;
let fallChipUnderChallenge = false; // 挑战追踪条在场时，倒地提示要让到它下面（见 play.css）
let shoveCount = 0; // 推倒冲量触发次数（自测与标定用）
// 实测身高（米）：模型加载后从渲染网格量出来，覆盖 config 里那个"根连杆生成高度"。
const measuredHeights = {};
let pendingHeightKey = null, pendingHeightFrames = 0;
function measureStandingHeight(robotKey) {
  pendingHeightKey = null;
  pendingHeightFrames = 0;
  robot.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(robot);
  // 机器人自己的竖直跨度（脚底到头顶），与离地间隙无关。
  measuredHeights[robotKey] = box.max.z - box.min.z;
  rail.sync();
}

/** 换机器人/换场景后量一次：体重决定最大外力，身高决定箭头长度，机器人配置决定力度系数与限速。 */
function measureRobotDragScale(robotKey = activeRobotKey) {
  dragState.appliedBody = -1;
  dragState.weight = robotWeight(model);
  const configured = Number(robots[robotKey]?.drag?.forcePerWeight);
  dragState.forcePerWeight = Number.isFinite(configured) && configured > 0 ? configured : DRAG_FORCE_PER_WEIGHT;
  const configuredSpeed = Number(robots[activeRobotKey]?.drag?.maxSpeed);
  dragState.maxSpeed = Number.isFinite(configuredSpeed) && configuredSpeed > 0 ? configuredSpeed : DRAG_MAX_SPEED;
  dragState.stabilize = robots[activeRobotKey]?.drag?.stabilize === true;
  dragState.shove = robots[activeRobotKey]?.drag?.shove === true;
  shove.active = false;
  shove.cooldownUntil = 0;
  fall.reset();
  const configuredFallen = Number(robots[activeRobotKey]?.drag?.fallenForcePerWeight);
  dragState.fallenForcePerWeight = Number.isFinite(configuredFallen) && configuredFallen > 0
    ? configuredFallen : DRAG_FORCE_PER_WEIGHT;
  const configuredTiltFull = Number(robots[activeRobotKey]?.drag?.tiltFull);
  const configuredTiltTaper = Number(robots[activeRobotKey]?.drag?.tiltTaper);
  dragState.tiltFull = Number.isFinite(configuredTiltFull) && configuredTiltFull > 0 ? configuredTiltFull : DRAG_TILT_FULL;
  dragState.tiltTaper = Number.isFinite(configuredTiltTaper) && configuredTiltTaper > 0 ? configuredTiltTaper : DRAG_TILT_TAPER;
  if (!(dragState.tiltFull > dragState.tiltTaper)) { // 阈值写反：回退到默认值，不让拖拽静默失效
    dragState.tiltFull = DRAG_TILT_FULL;
    dragState.tiltTaper = DRAG_TILT_TAPER;
  }
  dragState.rootBodyOf = -1;
  robot.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(robot);
  const height = box.max.z - box.min.z;
  // 真实身高要等姿态同步后再量：此刻渲染树还停在 MJCF 的默认姿态（可能是蹲姿）。
  pendingHeightKey = robotKey;
  pendingHeightFrames = 0;
  dragState.arrowMax = arrowMaxFor(height);
  dragState.leverLimit = leverLimitFor(height);
}

/**
 * 机身竖直度（机身 z 轴 · 世界 up）：1 = 站直，0 = 躺平，负数 = 翻过去了。
 * 倒地 / 起身判定与拖拽稳定性保护共用这一个读数。
 */
function robotUpDot() {
  if (!data || !model) return 1;
  if (dragState.rootBody <= 0) {
    let root = 1;
    while (model.body_parentid[root] > 0) root = model.body_parentid[root];
    dragState.rootBody = root;
  }
  return data.xmat[dragState.rootBody * 9 + 8];
}

/**
 * 发起一次推倒冲量。force 已按"绕脚的力矩"算好（drag-force.js 的 shoveForce）。
 * 抓取点太低压不住就返回 false：这一次手势只当普通拖拽处理。
 */
function startShove({ object, local, bodyId, direction, force, couple = SHOVE_COUPLE, seconds = shove.seconds }) {
  if (!data || !model || !(force > 0) || bodyId <= 0 || bodyId >= model.nbody) return false;
  let root = bodyId;
  while (model.body_parentid[root] > 0) root = model.body_parentid[root];
  shove.active = true;
  shove.until = data.time + seconds;
  shove.cooldownUntil = data.time + SHOVE_COOLDOWN;
  shove.bodyId = bodyId;
  shove.rootBody = root;
  shove.object = object;
  shove.local.copy(local);
  shove.direction.set(direction.x, direction.y, 0);
  if (shove.direction.lengthSq() < 1e-8) shove.direction.set(1, 0, 0);
  shove.direction.normalize();
  shove.force = force;
  shove.couple = couple;
  shoveCount += 1;
  return true;
}

/** 每个物理拍调用：冲量窗口内把力偶写进 xfrc_applied，窗口结束就清零。 */
function applyShove() {
  if (!data || !model) return;
  const bodies = [shove.bodyId, shove.rootBody];
  if (!shove.active) {
    // 收尾：上一拍施过力的两个连杆要清零，否则残留外力会一直跟着机器人。
    for (const body of bodies) {
      if (body > 0 && body < model.nbody) for (let i = 0; i < 6; i += 1) data.xfrc_applied[body * 6 + i] = 0;
    }
    return;
  }
  if (data.time >= shove.until) {
    shove.active = false;
    for (const body of bodies) {
      if (body > 0 && body < model.nbody) for (let i = 0; i < 6; i += 1) data.xfrc_applied[body * 6 + i] = 0;
    }
    return;
  }
  shove.object.localToWorld(shovePoint.copy(shove.local));
  const xipos = data.xipos;
  shoveForceVec.x = shove.direction.x * shove.force;
  shoveForceVec.y = shove.direction.y * shove.force;
  shoveForceVec.z = 0;
  // 正向力作用在被抓连杆的抓取点上（力臂不封顶：推倒靠的就是这个力臂）。
  dragCom.x = xipos[shove.bodyId * 3];
  dragCom.y = xipos[shove.bodyId * 3 + 1];
  dragCom.z = xipos[shove.bodyId * 3 + 2];
  wrenchAt(shoveForceVec, shovePoint, dragCom, shoveWrench);
  for (let i = 0; i < 6; i += 1) data.xfrc_applied[shove.bodyId * 6 + i] = shoveWrench[i];
  // 反向力作用在根连杆"脚下"（地面高度）：净平动为零，只留绕脚的力矩——原地倒，不会被拽飞。
  if (shove.couple > 0 && shove.rootBody > 0 && shove.rootBody < model.nbody) {
    const rootBase = shove.rootBody * 3;
    shoveGround.set(xipos[rootBase], xipos[rootBase + 1], 0);
    dragCom.x = xipos[rootBase];
    dragCom.y = xipos[rootBase + 1];
    dragCom.z = xipos[rootBase + 2];
    shoveForceVec.x = -shove.direction.x * shove.force * shove.couple;
    shoveForceVec.y = -shove.direction.y * shove.force * shove.couple;
    wrenchAt(shoveForceVec, shoveGround, dragCom, shoveCounter);
    for (let i = 0; i < 6; i += 1) data.xfrc_applied[shove.rootBody * 6 + i] = shoveCounter[i];
  }
}

/**
 * 每个物理拍调用一次：把拖拽向量换成作用在被抓连杆上的外力（world 系，绕连杆质心）。
 * 不在拖拽时把上一拍施过力的连杆归零，所以松手/换机器人不会留下残留外力。
 */
function applyDragForce() {
  if (!data || !model) return;
  const bodyId = robotDrag?.bodyId ?? -1;
  if (dragState.appliedBody >= 0 && dragState.appliedBody !== bodyId) {
    const stale = dragState.appliedBody * 6;
    for (let i = 0; i < 6; i += 1) data.xfrc_applied[stale + i] = 0;
    dragState.appliedBody = -1;
  }
  // 推倒冲量优先：窗口内不走速度限幅，也不再叠持续拖拽的力（两股力叠起来会把它拽飞）。
  if (shove.active || shove.bodyId > 0) {
    applyShove();
    if (shove.active) {
      dragState.appliedForce = shove.force;
      dragState.guardMode = 0;
      dragState.limited = false;
      updateDragUi?.();
      return;
    }
  }
  if (!robotDrag || bodyId <= 0 || bodyId >= model.nbody || dragState.weight <= 0) return;
  // 外力作用点跟着被抓的那块零件走：抓头拽会让机器人抬头，抓脚能把它拎起来。
  robotDrag.object.localToWorld(dragGrabPoint.copy(robotDrag.local));
  const xipos = data.xipos;
  dragCom.x = xipos[bodyId * 3];
  dragCom.y = xipos[bodyId * 3 + 1];
  dragCom.z = xipos[bodyId * 3 + 2];
  // 速度限幅看被抓连杆质心的平动速度，而不是抓取点速度：机器人翻滚时抓取点绕着质心甩，
  // 沿拖拽方向的分量可能反向，限幅就会失效、把机器人越拽越快（实测倒地后能被拽到 8 m/s 以上）。
  mujoco.mj_comVel(model, data);
  pointVelocity(data.cvel, bodyId, dragCom, dragCom, dragPointVelocity);
  const vector = robotDrag.vector;
  const length = vector.length();
  if (length > 1e-6) dragForceDirection.set(vector.x / length, vector.y / length, vector.z / length);
  const approachSpeed = dragForceDirection.dot(dragPointVelocity);
  dragForce(dragForceDirection, dragRatio(robotDrag.pixels), dragState.weight, dragForceOut, {
    forcePerWeight: dragState.forcePerWeight,
    maxSpeed: dragState.maxSpeed,
    approachSpeed,
  });
  if (!(dragForceOut.ratio > 0)) {
    dragState.appliedForce = 0;
    dragState.guardMode = 0;
    dragState.limited = false;
    return;
  }
  // 外力作用在被抓零件的抓取点上：抓头拽会让机器人抬头，抓脚能把它拎起来。
  wrenchAt(dragForceOut, dragGrabPoint, dragCom, dragWrench, dragState.leverLimit);
  dragState.guardMode = dragState.stabilize ? applyStabilityGuard() : 0;
  const base = bodyId * 6;
  for (let i = 0; i < 6; i += 1) data.xfrc_applied[base + i] = dragWrench[i];
  dragState.appliedBody = bodyId;
  // 读数显示"实际施加"的力（已经扣掉速度限幅与稳定性保护的衰减），不是手势想要的力。
  dragState.appliedForce = Math.hypot(dragWrench[0], dragWrench[1], dragWrench[2]);
  dragState.limited = dragForceOut.limiter < .999;
  updateDragUi?.(); // 机器人被拽走时箭头要跟着零件，不能留在按下时的位置
}

/**
 * 稳定性保护（只对 config.js 里 drag.stabilize 的机器人生效，origo 等不启用，行为不变）：
 * 换算在 drag-force.js 的 stabilityGuard，这里只负责取机身竖直度并把倍率乘到旋量上。
 */function applyStabilityGuard() {
  const bodyId = robotDrag.bodyId;
  if (dragState.rootBodyOf !== bodyId) {
    let root = bodyId;
    while (model.body_parentid[root] > 0) root = model.body_parentid[root];
    dragState.rootBody = root;
    dragState.rootBodyOf = bodyId;
  }
  // xmat 是行主序 3×3：机身 z 轴在世界系的分量 = 第 3 列 = xmat[base+2, base+5, base+8]。
  const upDot = data.xmat[dragState.rootBody * 9 + 8];
  const { scale, mode } = stabilityGuard(upDot, {
    tiltFull: dragState.tiltFull,
    tiltTaper: dragState.tiltTaper,
    fallenScale: dragState.fallenForcePerWeight / dragState.forcePerWeight,
  });
  if (scale !== 1) for (let i = 0; i < 6; i += 1) dragWrench[i] *= scale;
  return mode;
}

function hideDragUi() {
  dragArrow.visible = false;
  if (dragReadout) dragReadout.hidden = true;
}

// 启动阶段只取 MuJoCo：物理模型与渲染网格是"能看见机器人"的前提。
// ORT 与策略推迟到场景出现之后，让用户先看到机器人、先能转视角，
// 而不是盯着进度条等两份 WASM 一起落地。
async function initializeMujoco() {
  // 体积清单要先到：预登记的总量才是真实传输量（否则第一个条目没有总量，整条都不给字节数）。
  await loadAssetSizes();
  updateBootDownload("wasm", declareAsset("wasm/mujoco.wasm"), "engine");
  const mujocoUrl = await createWasmUrl(publicAsset("wasm/mujoco.wasm"), (progress) => updateBootDownload("wasm", progress, "engine"));
  mujoco = await loadMujoco({ locateFile: (file) => (file === "mujoco.wasm" ? mujocoUrl : file) });
    // WASM 已编译进模块，Blob URL 与其字节副本可以释放。
  URL.revokeObjectURL(mujocoUrl);
}

let ortRuntimePromise = null;
function loadOrtRuntime(track) {
  if (ortRuntimePromise) return ortRuntimePromise;
  ortRuntimePromise = (async () => {
    setStatus(tr("正在准备策略运行时…"));
    // 运行时 WASM 与它的模块胶水脚本互不依赖：并行取回，省掉胶水那段串行网络往返。
    const [ortUrl, ortModuleUrl] = await Promise.all([
      createWasmUrl(publicAsset("wasm/ort-wasm-simd-threaded.wasm"), track?.("ort", "wasm/ort-wasm-simd-threaded.wasm")),
      createModuleUrl(ortMjsUrl),
    ]);
    ort.env.wasm.wasmPaths = { mjs: ortModuleUrl, wasm: ortUrl };
    setStatus(tr("策略运行时已就绪"));
  })();
  ortRuntimePromise.catch(() => { ortRuntimePromise = null; });
  return ortRuntimePromise;
}

// 场景构建是纯 CPU 的 ~0.4–0.6 s，这段时间链路空着。策略权重与 ORT 运行时（线上 4.7 MB）
// 原本要等场景就绪才出发，这里提前拉进资产缓存：构建一结束 loadSelection 直接命中缓存，
// 不用再从零开始下。用 prefetchAsset 而不是 fetchBinary：请求在调用时同步发出，
// 主线程被构建占住时它照样在路上；正式请求看到同一个 in-flight 会等它，不会重复下载。
// 失败静默：真正的错误仍由 loadSelection 自己的请求报出来。
function warmPolicyAssets() {
  const policy = policies[activePolicyKey];
  if (!policy) return;
  const warm = (path) => {
    if (!path) return;
    prefetchAsset(new URL(publicAsset(path), location.href).href);
  };
  // fetchBinary 会先探 <path>.gz，产物里大二进制都带 .gz 兄弟文件，这里直接点 .gz。
  const gz = (path) => (path && !path.endsWith(".gz") ? `${path}.gz` : path);
  if (["rlJax", "rlJaxMimic"].includes(policy.mode)) {
    warm(gz(policy.jsManifest));
    warm(gz(policy.jsWeights));
  } else if (isKnownMlpPolicy(policy)) {
    // 纯 MLP 的图，loadSelection 用 JS 前向跑（mlp-policy.js），不拉 ORT 那 3.6 MB 的 wasm。
    // 这里只预取权重；万一图结构解析不了要回退 ORT，wasm 由 loadSelection 自己按需拉。
    warm(gz(policy.file));
  } else {
    warm("wasm/ort-wasm-simd-threaded.wasm.gz");
    warm(ortMjsUrl);
    warm(gz(policy.file));
  }
}

// 场景阶段的占位策略：只有姿态与增益，没有推理。
// 让 reset()、telemetry、地形编辑这些共用代码在没有策略时也能正常工作。
function holdProfile(robotKey) {
  const base = policies[robots[robotKey].defaultPolicy];
  return {
    mode: "hold",
    taskLabel: tr("待机"),
    name: tr("保持姿态"),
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

// 机器人包与 MuJoCo 引擎互不依赖：两路下载并行，引擎编译（CPU）期间网格（网络）已经在路上。
// 进度条目按"资源"窗口登记，条 = 引擎窗口 + 资源窗口各自份额之和。
function prepareRobotAsset(robotKey) {
  const config = robots[robotKey];
  const preferred = policies[activePolicyKey];
  const initialPolicy = preferred && preferred.robot === robotKey ? preferred : policies[config.defaultPolicy];
  const scenePath = initialPolicy.scene || config.scene;
  return loadAssetSizes().then(() => {
    // 清单里带着这个场景要下哪些文件：先按它整包预登记，读数从第一帧起就是整包真实传输量，
    // 不用等场景 XML 到了才补齐（线上会先只显示引擎那 2.5 MiB，0.2 s 后才跳成 9.9 MiB）。
    for (const [file, transfer, raw] of packageFiles(scenePath)) {
      updateBootDownload(file, { loaded: 0, total: transfer, raw }, "assets");
    }
    return robotPackage(robotKey, (progress, file) => updateBootDownload(file, progress, "assets"), scenePath);
  });
}

// 只加载机器人与场景（不含策略），这是"场景可见"里程碑的最短路径。
// assetTask：机器人包已经在下载（与引擎并行）时直接等它，不再重开一轮请求。
async function loadRobotOnly(robotKey, assetTask) {
  const config = robots[robotKey];
  // 首屏直接按 URL 里选中的策略建场景，避免"先建默认场景、再为换场景重建第二套"把 WASM 堆顶爆。
  const preferred = policies[activePolicyKey];
  const initialPolicy = preferred && preferred.robot === robotKey ? preferred : policies[config.defaultPolicy];
  const scenePath = initialPolicy.scene || config.scene;
  const robotAsset = await (assetTask ?? robotPackage(robotKey, (progress, file) => updateBootDownload(file, progress, "assets"), scenePath));
  setBootStage(tr("$ 正在构建物理模型与渲染网格"), "build");
  // 物理模型只吃碰撞网格：先编译 MuJoCo（主线程同步），折痕法线此刻正在 worker 里并行算，
  // 两段原本串行的 1.7 s 级工作就此重叠。
  // 碰撞网格走内联顶点 / 面（physics-inline.js），不再逐件 vfs.addBuffer：
  // addBuffer 是逐字节过 embind（22 件 / 7.2 MB 实测 1.7 s），内联后同样数据只要 ~0.15 s 改写。
  const vfs = new mujoco.MjVFS();
  const compileStarted = performance.now();
  createMujocoModel(compileReadyXml(robotAsset.physicsXml, robotAsset.meshes), terrainBoxes().length, vfs, config, initialPolicy);
  if (import.meta.env.DEV) {
    window.__bootTimings = { ...(window.__bootTimings || {}), modelCompileMs: Math.round(performance.now() - compileStarted) };
  }
  robotVfs?.delete?.();
  robotVfs = vfs;
  baseSceneXml = robotAsset.physicsXml;
  baseSceneMeshes = robotAsset.meshes;
  activeScenePath = scenePath;
  // 折痕法线：worker 里算完就接过来（通常此刻已经算完；worker 不可用则 buildRobot 回退主线程算）。
  await robotAsset.creased?.task;
  const visual = buildRobot(robotAsset);
  disposeRobot(robot);
  robot.add(visual.group);
  applyAppearance(robot, currentAppearance(), { environment: view.environment() });
  bodyNodes.clear();
  visual.nodes.forEach((node, name) => bodyNodes.set(name, node));
  measureRobotDragScale(robotKey);
  activeRobotKey = robotKey;
  view.setRingScale?.(config.height);
  activePolicy = holdProfile(robotKey);
  policySession = null;
  simulation.action = new Float32Array(config.jointNames.length);
  view.camera.position.fromArray(config.camera);
  view.orbit.target.set(0, 0, config.target);
  setComparisonMode(false);
  $("policy").title = tr("策略正在后台加载…");
  reset({ notify: false });
  cameraFollowVerticalOffset = view.orbit.target.z - rootLinkNode(bodyNodes).position.z;
  renderTerrain();
  // 着色器预热：场景此刻已是最终态（机器人 + 外观 + 地形），让驱动在后台并行编译 / 链接，
  // 首帧渲染就不用同步等 onFirstUse（实测 1.6 s）。不 await：与后面的装配工作重叠。
  view.warmShaders?.();
  // 首次加载不经过 loadSelection，下拉框要在这里同步，否则会显示成别的机器人。
  $("robotModel").value = robotKey;
  populatePolicies(robotKey, activePolicyKey);
  $("trackerViewport").setAttribute("aria-label", tr("{0} MuJoCo 策略仿真画面", config.name));
}

// 释放当前物理模型。切换地形需要重新编译整份 XML（含机器人网格凸包），
// 若旧模型仍在内存里，新旧两份叠加会超出 wasm32 的 2 GB 上限并抛出 std::bad_alloc。
function releasePhysicsState() {
  referenceData?.delete?.(); referenceData = null;
  data?.delete?.(); data = null;
  model?.delete?.(); model = null;
}

// 可编译 MJCF：先叠加地形（XML 小，DOMParser / XMLSerializer 都便宜），再把碰撞网格写进
// <mesh vertex=… face=…/>。顺序反过来会让 4.9 MB 的内联文本在 DOM 里白走一遍。
function compileReadyXml(sceneXml, meshes) {
  return inlinePhysicsMeshes(terrainXml(sceneXml), meshes).xml;
}

function createMujocoModel(xml, terrainCount, vfs = robotVfs, config = robots[activeRobotKey], policy = activePolicy, { releaseFirst = false } = {}) {
  if (releaseFirst) releasePhysicsState();
  const nextModel = mujoco.MjModel.from_xml_string(xml, vfs);
  let nextData;
  try {
    nextData = new mujoco.MjData(nextModel);
    const expectedTimestep = config === robots.origo ? 0.005 : MUJOCO_TIMESTEP;
    const expectedPhysicsSteps = config === robots.origo ? ORIGO_POLICY_PHYSICS_STEPS : POLICY_PHYSICS_STEPS;
    const expectedPolicyDt = expectedTimestep * expectedPhysicsSteps;
    const ratio = expectedPolicyDt / nextModel.opt.timestep;
    if (Math.abs(nextModel.opt.timestep - expectedTimestep) > 1e-9 || !Number.isInteger(ratio) || ratio !== expectedPhysicsSteps) {
      throw new Error(tr("MuJoCo timestep 必须为 {0}s，策略周期必须由 {1} 个物理步组成。", expectedTimestep, expectedPhysicsSteps));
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
function buildReferenceGhost(asset, show = false) {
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
  // 参考虚影默认保持旧策略的隐藏行为；JAX Mimic 验收时显示蓝色参考与实体跟踪的差异。
  if (show) view.scene.add(referenceGhost);
  visual.nodes.forEach((node, name) => referenceBodyNodes.set(name, node));
  referenceData?.delete?.();
  referenceData = new mujoco.MjData(model);
  referenceRenderedFrame = -1;
}

async function prepareSuperMimicAssets(policy, asset, track) {
  referenceAnchor = null;
  if (!referenceCatalog || referenceCatalogPath !== policy.motionFile) {
    const bytes = await fetchBinary(publicAsset(policy.motionFile), track?.(`motion:${policy.motionFile}`, policy.motionFile));
    referenceCatalog = parseMotionCatalog(new TextDecoder().decode(bytes));
    referenceCatalogPath = policy.motionFile;
    referenceClip = null;
  }
  buildReferenceGhost(asset, policy.mode === "rlJaxMimic");
  $("motionClip").replaceChildren(...referenceCatalog.clips.map((clip) => new Option(motionOptionLabel(shortMotionTitle(clip.title), clip.frames / referenceCatalog.fps), clip.id)));
  syncMotionChips(policy);
}

// M1 动作跟踪：与 Mini3 同构，一段权重 + 多段参考动作。
async function prepareM1TrackingAssets(policy, asset, track) {
  buildReferenceGhost(asset);
  $("motionClip").replaceChildren(...policy.motions.map((motion) => {
    const option = new Option(motionOptionLabel(motion.title, motion.seconds), motion.id);
    return option;
  }));
  const wanted = new URLSearchParams(location.search).get("motion");
  const startId = policy.motions.some((motion) => motion.id === wanted) ? wanted : policy.motions[0].id;
  $("motionClip").value = startId;
  await loadM1TrackClip(policy, startId, track);
  if (wanted) {
    const url = new URL(location.href);
    url.searchParams.delete("motion");
    history.replaceState(null, "", url);
  }
  syncMotionChips(policy);
}

// Mini3 四动作：一段权重 + 多段参考动作，界面上一栏。
async function prepareBridgeMotionAssets(policy, asset, track) {
  buildReferenceGhost(asset);
  $("motionClip").replaceChildren(...policy.motions.map((motion) => {
    const option = new Option(motionOptionLabel(motion.title, motion.seconds), motion.id);
    return option;
  }));
  // 「表演」一键入口跳过来时带着 ?motion=：启动后直接放那一段，而不是默认的第一段。
  const wanted = new URLSearchParams(location.search).get("motion");
  const startId = policy.motions.some((motion) => motion.id === wanted) ? wanted : policy.motions[0].id;
  $("motionClip").value = startId;
  await loadBridgeMotionClip(policy, startId, track);
  if (wanted) {
    // 用完就清掉：否则刷新一次又会自动放同一段。
    const url = new URL(location.href);
    url.searchParams.delete("motion");
    history.replaceState(null, "", url);
  }
  syncMotionChips(policy);
}

async function loadBridgeMotionClip(policy, id, track) {
  const motion = policy.motions.find((entry) => entry.id === id) ?? policy.motions[0];
  const bytes = await fetchBinary(publicAsset(motion.file), track?.(`motion:${motion.file}`, motion.file));
  bridgeMotionClipRaw = parseBridgeMotion(new TextDecoder().decode(bytes));
  bridgeMotionTitle = motion.title; // 铭牌用配置里的动作名（已过 tr），不用资产里的源文件名
  bridgeMotionClip = referenceAlignMode === "rotate"
    ? rotateMotionToZeroYaw(bridgeMotionClipRaw)
    : bridgeMotionClipRaw;
  if (bridgeMotionNormalizeOrientation) bridgeMotionClip = normalizeMotionOrientation(bridgeMotionClip);
  referenceRenderedFrame = -1;
  referenceAnchor = null;
  return bridgeMotionClip;
}

async function loadM1TrackClip(policy, id, track) {
  const motion = policy.motions.find((entry) => entry.id === id) ?? policy.motions[0];
  const bytes = await fetchBinary(publicAsset(motion.file), track?.(`motion:${motion.file}`, motion.file));
  m1TrackClip = parseM1Motion(new TextDecoder().decode(bytes));
  m1TrackTitle = motion.title;
  referenceRenderedFrame = -1;
  referenceAnchor = null;
  return m1TrackClip;
}

// 跟踪策略的动作片段：桌面端在左下 hero 里给一排胶囊（与「切换策略」同一套样式）；
// 移动端顶栏下拉（#motionClip）照旧。两边共用 #motionClip 的值，点击都走 applyMotionClip。
function syncMotionChips(policy = activePolicy) {
  const list = $("motionList");
  if (!list) return;
  const mode = policy?.mode;
  const entries = ["bridgeMotion", "m1EduTracking"].includes(mode)
    ? (policy.motions ?? []).map((motion) => ({ id: motion.id, title: motion.title }))
    : ["supermimic", "rlJaxMimic"].includes(mode)
      ? (referenceCatalog?.clips ?? []).map((clip) => ({ id: clip.id, title: shortMotionTitle(clip.title) }))
      : [];
  $("heroMotions").hidden = entries.length === 0;
  $("railMotionCount").textContent = tr("{0} 项", entries.length);
  const current = $("motionClip").value;
  list.replaceChildren(...entries.map((entry) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "rail-item";
    item.dataset.motion = entry.id;
    item.textContent = entry.title;
    const on = entry.id === current;
    item.classList.toggle("sel", on);
    item.setAttribute("aria-pressed", String(on));
    item.onclick = () => {
      if (entry.id === $("motionClip").value) return;
      $("motionClip").value = entry.id;
      syncMotionChips();   // 先把高亮翻过去，再让 change 去加载动作。
      $("motionClip").dispatchEvent(new Event("change", { bubbles: true }));
    };
    return item;
  }));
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
  // 桌面端的动作胶囊跟着当前策略走：切回速度策略必须收起，不能留在左下角。
  syncMotionChips();
  syncStageInset();
}

function clearTerrainVisual() {
  terrainVisual.traverse((node) => {
    if (node.isMesh || node.isLine) {
      node.geometry.dispose();
      node.material.dispose();
    }
  });
  terrainVisual.clear();
  terrainEdgePoints.length = 0;
  pitchMesh = null;
}

// 两种跟踪模式的动作下拉统一成「名称 · N s」；origo 的资产标题带英文尾巴（"行走 · Walk"），显示时去掉。
// 资产里的动作名是中英双语「行走 · Walk」：中文取前半，英文取后半（只有一半时照原样）。
const shortMotionTitle = (title) => {
  const parts = String(title ?? "").split(" · ");
  return isEnglish() && parts.length > 1 ? parts.slice(1).join(" · ") : parts[0];
};
const motionOptionLabel = (title, seconds) => (Number.isFinite(seconds) && seconds > 0
  ? `${title} · ${Math.round(seconds)} s`
  : title);

// 地形件的棱线：所有盒体的边攒进一个 LineSegments（一次绘制），在渲染函数末尾 flush。
// 盒体只靠大色块分不出体积，补一圈细线后坡道 / 阶梯 / 方块才读得出形状。
const terrainEdgePoints = [];
const terrainEdgeScratch = new THREE.Vector3();
function collectTerrainEdges(mesh) {
  const edges = new THREE.EdgesGeometry(mesh.geometry, 28);
  const position = edges.getAttribute("position");
  mesh.updateMatrix();
  for (let i = 0; i < position.count; i += 1) {
    terrainEdgeScratch.fromBufferAttribute(position, i).applyMatrix4(mesh.matrix);
    terrainEdgePoints.push(terrainEdgeScratch.x, terrainEdgeScratch.y, terrainEdgeScratch.z);
  }
  edges.dispose();
}
function flushTerrainEdges() {
  if (!terrainEdgePoints.length) return;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(terrainEdgePoints, 3));
  terrainEdgePoints.length = 0;
  const ink = terrainInk();
  terrainVisual.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    color: ink.edge, transparent: true, opacity: ink.edgeOpacity,
  })));
}

function addVisualBox(definition, accent = 0x7f9bb0, options = {}) {
  let geometry;
  if (definition.type === "ramp") {
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(rampVertices(definition), 3));
    geometry.setIndex(rampFaces);
    geometry = geometry.toNonIndexed();
    geometry.computeVertexNormals();
  } else geometry = new THREE.BoxGeometry(definition.sx * 2, definition.sy * 2, definition.sz * 2);
  // 场地道具和地面一样是哑光（specularIntensity = 0）：不吃平行光在掠射角下的高光，
  // 否则相机朝轮廓光（+y）方向看时，箱体顶面 / 坡面会整片发白，和地面被洗白是同一个问题。
  const mesh = new THREE.Mesh(geometry, new THREE.MeshPhysicalMaterial({ color: accent, roughness: .76, metalness: .03, specularIntensity: 0 }));
  mesh.position.set(definition.x, definition.y, definition.z);
  mesh.rotation.z = definition.yaw || 0;
  // 网顶斜杆要在 x-z 平面内倾斜，绕 y 轴转。
  mesh.rotation.y = definition.pitch || 0;
  mesh.castShadow = options.castShadow !== false;
  mesh.receiveShadow = options.receiveShadow !== false;
  terrainVisual.add(mesh);
  if (options.edges !== false) collectTerrainEdges(mesh);
}

// 地形可视件配色：暗场是比地面亮一档的石墨（盒体只靠大色块分不出体积，必须和地面拉开），
// 棱线是中性偏冷的细线（原来偏青，和霓虹网格是一套）；浅场是中性浅灰——
// 原来的浅场盒体带一层灰绿 / 青（0xb0bcb2 / 0x8fb9bd），是旧配色留下的，和"纸面摄影棚"不搭。
const terrainInk = () => (stageDark
  ? { box: 0x343a43, element: 0x3c444e, board: 0x2a2f36, post: 0xc8ced4, net: .22, edge: 0x6f7d8a, edgeOpacity: .55 }
  : { box: 0xb9c0c7, element: 0xa9b2bb, board: 0xd8dde2, post: 0xf2f5f6, net: .32, edge: 0x6c7a84, edgeOpacity: .5 });

// 草皮贴图按主题重绘：保留原图（dm_control 的 pitch.png）自带的绿色、割草条纹和白色标线，
// 只改配色与质感——暗场是"夜场"（草色压暗偏冷、标线留亮、场心有一圈灯光），浅场是白天的鲜绿。
// 之前是按亮度整体重绘成单色板岩，把绿和条纹全抹掉了，所以看起来像一块灰板。
// 像素只处理一次并缓存，切主题不重复算。
const themedPitchCache = new Map();
const PITCH_LOOK = {
  dark: { turf: .5, desat: .12, cool: 1.1, line: [176, 188, 184], stripe: .16, mottle: .16, grain: .1, vignette: .16 },
  // 浅场别用原图的鲜绿直接放大：亮场打光会把绿色推到荧光色，观感很廉价。
  // 压暗一档、去一点饱和、条纹对比收一半，才像白天的草皮。
  light: { turf: .9, desat: .28, cool: 1, line: [250, 252, 248], stripe: .05, mottle: .12, grain: .08, vignette: .05 },
};
// 低频斑驳与细颗粒各一张小噪声图，用 overlay 叠到草皮上（GPU 合成，比逐像素算噪声快得多）。
const pitchNoise = (() => {
  const lattice = (x, y, seed) => {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const valueNoise = (x, y, seed) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = lattice(x0, y0, seed);
    const b = lattice(x0 + 1, y0, seed);
    const c = lattice(x0, y0 + 1, seed);
    const d = lattice(x0 + 1, y0 + 1, seed);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  const build = (size, cell, seed) => {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const frame = ctx.createImageData(size, size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const byte = Math.max(0, Math.min(255, Math.round(128 + (valueNoise(x / cell, y / cell, seed) - .5) * 200)));
        const i = (y * size + x) * 4;
        frame.data[i] = byte;
        frame.data[i + 1] = byte;
        frame.data[i + 2] = byte;
        frame.data[i + 3] = 255;
      }
    }
    ctx.putImageData(frame, 0, 0);
    return canvas;
  };
  return { mottle: build(128, 22, 7), grain: build(256, 1, 11) };
})();
function themedPitchTexture(dark) {
  const key = dark ? "dark" : "light";
  if (themedPitchCache.has(key)) return themedPitchCache.get(key);
  const image = soccerPitchImage;
  if (!image || !image.width) return null;
  const look = PITCH_LOOK[key];
  const width = image.width;
  const height = image.height;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const frame = ctx.getImageData(0, 0, width, height);
  const px = frame.data;
  for (let y = 0; y < height; y += 1) {
    const v = (y + .5) / height - .5;
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const luma = (px[i] * .2126 + px[i + 1] * .7152 + px[i + 2] * .0722) / 255;
      // 标线：原图里接近纯白的像素；草皮：其余部分（两条草色围绕 .547 起伏）
      const line = Math.min(1, Math.max(0, (luma - .72) / .14));
      const lineMix = line * line * (3 - 2 * line);
      const stripe = 1 + Math.max(-1.5, Math.min(1.5, (luma - .547) / .036)) * look.stripe;
      // 夜场：场心亮、边线暗，像灯光打在中间
      const u = (x + .5) / width - .5;
      const vignette = look.vignette ? 1 + look.vignette * (.5 - Math.min(1, (u * u + v * v) * 3.2)) : 1;
      const k = look.turf * stripe * vignette;
      let r = px[i] * k;
      let g = px[i + 1] * k;
      let b = px[i + 2] * k;
      if (look.desat) {
        const gray = r * .2126 + g * .7152 + b * .0722;
        r += (gray - r) * look.desat;
        g += (gray - g) * look.desat;
        b += (gray - b) * look.desat;
        b *= look.cool;
      }
      px[i] = r + (look.line[0] - r) * lineMix;
      px[i + 1] = g + (look.line[1] - g) * lineMix;
      px[i + 2] = b + (look.line[2] - b) * lineMix;
    }
  }
  ctx.putImageData(frame, 0, 0);
  // 斑驳 + 颗粒：两张小噪声图 overlay 叠上去
  ctx.globalCompositeOperation = "overlay";
  ctx.globalAlpha = look.mottle;
  ctx.drawImage(pitchNoise.mottle, 0, 0, width, height);
  ctx.globalAlpha = look.grain;
  ctx.fillStyle = ctx.createPattern(pitchNoise.grain, "repeat");
  ctx.fillRect(0, 0, width, height);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  themedPitchCache.set(key, texture);
  return texture;
}

function renderTerrain() {
  clearTerrainVisual();
  propNodes.clear();
  view.grid.visible = terrainState.kind !== "football";
  // 阴影框按场景给：足球场收紧到 ±3.2 m（纹素 3.1 mm，影子更细），其余场景 ±5 m 罩住整块 10 x 8 m 场地。
  // 两种情况下框都钉在原点不跟机器人走：静态影子零游动，箱子/围挡的影子也不会随机器人进出框而闪。
  view.setShadowExtent?.(
    terrainState.kind === "football" ? 3.2 : 5,
    terrainState.kind === "football" ? { x: 3.2, y: 2.6 } : { x: 5.5, y: 4.4 },
  );
  // 草皮本身就是被照亮的面：再叠一层加色白光只会把草洗成奶白（用户看到的"亮斑"就是它），足球场收掉光池。
  view.setPoolScale?.(terrainState.kind === "football" ? 0 : 1);
  if (terrainState.kind === "football") {
    renderFootball();
    return;
  }
  // 地面颜色归 scene.js 的舞台主题管（暗场近黑 + 雾），这里只管地形件自己的颜色。
  const ink = terrainInk();
  for (const definition of profileBoxes()) addVisualBox(definition, ink.box);
  for (const element of terrainState.elements) for (const definition of elementBoxes(element)) addVisualBox(definition, ink.element);
  flushTerrainEdges();
}

// 足球场：草皮贴图（dm_control 素材）+ 球门/广告板（几何体）+ 动态足球。
// 贴图是 4:3，场地也是 4:3，所以标线不会被拉伸；两张图合计约 41 KB。
// 草皮图自己用 Image 加载：按主题重绘（见 themedPitchTexture）要在图就绪之后做，
// TextureLoader 的回调挂在贴图上，换图不方便。
let soccerTextures = null;
let soccerPitchImage = null;
let pitchMesh = null;
const soccerPitchReady = new Promise((resolve) => {
  const image = new Image();
  image.onload = () => { soccerPitchImage = image; resolve(image); };
  image.onerror = () => resolve(null);
  image.src = "/textures/soccer/pitch.png";
});
// 图到了就地把草皮换成按主题重绘的版本（不重建地形，机器人与物理状态都不受影响）。
soccerPitchReady.then(() => {
  if (!pitchMesh || terrainState.kind !== "football") return;
  const map = themedPitchTexture(stageDark);
  if (!map) return;
  pitchMesh.material.map = map;
  pitchMesh.material.color.set(0xffffff);
  pitchMesh.material.needsUpdate = true;
});
function soccerTextureSet() {
  if (!soccerTextures) {
    const loader = new THREE.TextureLoader();
    // 球面 UV 是等距圆柱投影：球贴图已按 cube 六面烘成经纬图，直接铺一次，不再平铺。
    const ball = loader.load("/textures/soccer/ball.png");
    ball.colorSpace = THREE.SRGBColorSpace;
    ball.anisotropy = 4;
    soccerTextures = { ball };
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
function addNetQuad(p1, p2, p3, p4, opacity = .32) {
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
    map: texture, transparent: true, opacity, side: THREE.DoubleSide,
    depthWrite: false, roughness: .95, metalness: 0,
  }));
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  // 球网只挡球、不挡机器人：双击导航点穿过去，落到网后的地面（见 user-controls.js 的 setWalkTarget）。
  mesh.userData.pickThrough = true;
  terrainVisual.add(mesh);
  return mesh;
}

// 三角网面（侧网是三角形，用四边形退化 UV 会塌陷）
function addNetTriangle(p1, p2, p3, opacity = .34) {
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
    map: texture, transparent: true, opacity, side: THREE.DoubleSide,
    depthWrite: false, roughness: .95, metalness: 0,
  }));
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.userData.pickThrough = true;
  terrainVisual.add(mesh);
  return mesh;
}

function renderFootball() {
  const { length, width, goalW, goalH, goalDepth, postR, netInset, ballR, boardGap, boardGapEnd, boardT } = FOOTBALL;
  const textures = soccerTextureSet();
  const ink = terrainInk();
  const pitchMap = themedPitchTexture(stageDark);
  // 场外草带：比草皮暗一档的绿，把"一块贴图"变成有缓冲区的球场。
  // 外沿直接取围挡（广告板）的外框：之前按 length+1.1 / width+1.1 铺，
  // 两侧比围挡多出 0.27 m、两端又短 0.28 m，围栏和草地看起来没对齐。
  const apronX = length / 2 + boardGapEnd + boardT;
  const apronY = width / 2 + boardGap + boardT;
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(apronX * 2, apronY * 2),
    // 草皮和地面一样是哑光（specularIntensity = 0）：不吃平行光在掠射角下的高光。
    new THREE.MeshPhysicalMaterial({ color: stageDark ? 0x16301f : 0x3f7a3a, roughness: .96, specularIntensity: 0 }),
  );
  apron.position.z = 0.0012;
  apron.receiveShadow = true;
  terrainVisual.add(apron);
  // 草皮不能带按深度斜率缩放的 polygonOffset：它会把整块草皮往相机方向拉
  // （掠射角下能拉出几厘米），把只高出 2 mm 的脚下光环一起吞掉——
  // 机位稍有变化，光环就整圈或半圈地时隐时现，这就是"场地光影在抖"。
  // 草皮比草带高 1.8 mm、比地面网格线高 2 mm，深度缓冲本身就分得开。
  const pitch = new THREE.Mesh(
    new THREE.PlaneGeometry(length, width),
    // 图还没加载完时先用纯色（暗场近黑 / 浅场浅灰），图到了再就地换贴图。
    new THREE.MeshPhysicalMaterial({
      color: pitchMap ? 0xffffff : (stageDark ? 0x16301f : 0x3f7a3a),
      map: pitchMap,
      roughness: .95,
      specularIntensity: 0,
    }),
  );
  pitchMesh = pitch;
  pitch.position.z = 0.003;
  pitch.receiveShadow = true;
  terrainVisual.add(pitch);

  // ---- 球门：标准足球门形制 ----
  // 两根前立柱 + 横梁；网从横梁向后斜下挂到地面后底梁（不是箱子形），
  // 侧面是三角形网，后底梁贴地。参考真实球门的门线/横梁/后支架关系。
  const hl = length / 2;
  const halfW = goalW / 2;
  const steel = new THREE.MeshStandardMaterial({ color: ink.post, roughness: .34, metalness: .3 });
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
      ink.net,
    );
    // 两侧三角网：立柱 -> 横梁 -> 后底
    for (const y of [netW / 2, -netW / 2]) addNetTriangle(
      [frontX - side * netInset, y, 0],
      [frontX - side * netInset, y, netTop],
      [backX, y, netInset],
      ink.net,
    );
  }

  for (const board of footballBoards()) addVisualBox(board, ink.board);

  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(ballR, 24, 16),
    new THREE.MeshStandardMaterial({ map: textures.ball, roughness: .55 }),
  );
  ball.castShadow = true;
  terrainVisual.add(ball);
  propNodes.set("soccer_ball", ball);
  flushTerrainEdges();
}

async function applyTerrain() {
  if (!mujoco || !baseSceneXml || selectionBusy) return;
  const resume = simulation.running;
  let applied = false;
  const previousTerrain = lastAppliedTerrain;
  setSelectionBusy(true);
  await stopSimulation();
  simulation.running = false;
  $("start").textContent = tr("开始");
  const definitions = terrainBoxes();
  setStatus(tr("正在同步地形碰撞…"));
  setNotice(tr("正在同步地形碰撞…"));
  try {
    if (definitions.length > TERRAIN_SLOT_COUNT) throw new Error(tr("地形最多支持 {0} 个碰撞组件。", TERRAIN_SLOT_COUNT));
    // 碰撞拓扑属于 MuJoCo 宽相检查的一部分；只编译当前地形，
    // 机器人网格资产继续保留在内存中。编译前必须释放旧模型：两份模型同时在内存里
    // 会超出 wasm32 的 2 GB 上限，直接抛 std::bad_alloc。
    await new Promise((resolve) => setTimeout(resolve, 0));
    createMujocoModel(compileReadyXml(baseSceneXml, baseSceneMeshes), definitions.length, robotVfs, robots[activeRobotKey], activePolicy, { releaseFirst: true });
    if (["supermimic", "rlJaxMimic"].includes(activePolicy?.mode)) referenceData = new mujoco.MjData(model);
    renderTerrain();
    reset({ notify: false });
    lastAppliedTerrain = JSON.parse(JSON.stringify(terrainState));
    setStatus(tr("物理引擎已就绪"), "ready");
    // 说清"切到了哪个预设"，而不是笼统地说"已应用自定义地形"。
  const presetLabel = document.querySelector(`[data-scene-preset="${terrainState.kind}"]`)?.textContent?.trim();
  setNotice(tr("已切换到「{0}」，碰撞同步完成。", presetLabel || (terrainState.kind === "flat" ? tr("平地训练场") : tr("该地形"))));
    syncScenePresets();
    applied = true;
  } catch (error) {
    // 编译失败时不能停在"没有物理模型"的坏状态：回退到上一次成功应用的地形。
    if (!previousTerrain) throw error;
    Object.assign(terrainState, JSON.parse(JSON.stringify(previousTerrain)));
    try {
      createMujocoModel(compileReadyXml(baseSceneXml, baseSceneMeshes), terrainBoxes().length, robotVfs, robots[activeRobotKey], activePolicy, { releaseFirst: true });
      renderTerrain();
      reset({ notify: false });
      syncScenePresets();
      setStatus(tr("物理引擎已就绪"), "ready");
      setNotice(tr("地形切换失败：物理引擎内存不足，已回退到上一个地形。"));
    } catch {
      setStatus(tr("地形编译失败"), "error");
      setNotice(tr("地形编译失败：请刷新页面或切换到更轻的画质档位后重试。"));
    }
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
  rail.sync();
}

const rail = createRail({
  $,
  robots,
  policies,
  policiesForRobot,
  state: () => ({ robotKey: activeRobotKey, policyKey: activePolicyKey, policy: activePolicy, policyDt: actualPolicyDt }),
  heightOf: (key) => measuredHeights[key],
  onSelectRobot: (key) => loadSelection(key).catch((error) => setNotice(error.message, true)),
  onSelectPolicy: (key) => loadSelection(activeRobotKey, key).catch((error) => setNotice(error.message, true)),
});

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
      throw new Error(tr("rlJax 策略使用 JS 前向，不应调用 ONNX 会话"));
    },
  };
}

async function loadSelection(robotKey, policyKey = robots[robotKey].defaultPolicy, { quiet = false, keepChallenge = false } = {}) {
  if (selectionBusy) return;
  // 换机型 / 换策略等于换关卡，进行中的挑战作废；keepChallenge 是"为了开这一关而切"，不能把刚起的挑战作废。
  if (!keepChallenge) challenges.abort();
  const wasRunning = simulation.running;
  setSelectionBusy(true);
  if (!quiet) showSelectionProgress(tr("正在切换至 {0}", robots[robotKey].name));
  await stopSimulation();
  const nextPolicy = policies[policyKey];
  let session, visual, vfs, robotAsset, nextRlJaxPolicy, changeRobot = false;
  try {
    if (!nextPolicy || nextPolicy.robot !== robotKey) throw new Error(tr("机器人与策略不匹配"));
    if (!model) setBootStage(tr("$ 正在加载 {0} 与策略资源", robots[robotKey].name), "policy");
    if (!quiet) setSelectionProgressStage(tr("正在并行获取机器人与策略资源"), "download");
    await loadAssetSizes(); // 体积清单：让"X / Y"从第一个字节起就是整包真实传输量
    setStatus(tr("正在加载 {0}…", robots[robotKey].name));
    const scenePath = nextPolicy.scene || robots[robotKey].scene;
    changeRobot = !model || robotKey !== activeRobotKey || scenePath !== activeScenePath;
    const cachedSession = policySessionCache.get(policyKey);
    const robotTask = changeRobot ? robotPackage(robotKey, (progress, file) => updateSelectionDownload(`robot:${robotKey}:${file}`, progress), scenePath) : Promise.resolve(null);
    // rlJax 策略的推理走浏览器原生 JS 前向（RoboRigoPolicy），ONNX 只是历史遗留的并行文件：
    // 以前这里照样下载 ONNX 并建 ORT 会话，多花 ~1.2 MB 下载与一次 wasm 会话初始化，纯属浪费。
    const usesOnnx = !["rlJax", "rlJaxMimic"].includes(nextPolicy.mode);
    // 策略权重与 ORT 的 WASM 互不依赖，并行取；只在建会话前才需要两者都到齐。
    const bytesTask = !usesOnnx || cachedSession
      ? null
      : fetchBinary(publicAsset(nextPolicy.file), trackDownload(`policy:${policyKey}`, nextPolicy.file));
    const sessionTask = !usesOnnx
      ? Promise.resolve(createRlJaxSessionStub(nextPolicy, robots[robotKey]))
      : cachedSession || (async () => {
        if (!isKnownMlpPolicy(nextPolicy)) {
          const [modelBytes] = await Promise.all([bytesTask, loadOrtRuntime(trackDownload)]);
          return ort.InferenceSession.create(new Uint8Array(modelBytes), { executionProviders: ["wasm"] });
        }
        // 纯 MLP 的图：先等权重，用 JS 前向试着建会话（mlp-policy.js），能解析就不碰 ORT 的 3.6 MB wasm；
        // 图结构不是「Gemm/Elu 交替的 float32 MLP」就回退 ORT，行为与以前完全一致。
        const modelBytes = await bytesTask;
        const mlpSession = createMlpSession(modelBytes);
        if (mlpSession) return mlpSession;
        await loadOrtRuntime(trackDownload);
        return ort.InferenceSession.create(new Uint8Array(modelBytes), { executionProviders: ["wasm"] });
      })();
    if (usesOnnx && !policySessionCache.has(policyKey)) {
      policySessionCache.set(policyKey, sessionTask);
      sessionTask.catch(() => policySessionCache.delete(policyKey));
    }
    const jsPolicyTask = ["rlJax", "rlJaxMimic"].includes(nextPolicy.mode)
      ? rlJaxPolicyCache.get(policyKey) || (async () => {
        const [manifestBytes, weightBytes] = await Promise.all([
          fetchBinary(publicAsset(nextPolicy.jsManifest), trackDownload(`policy:${policyKey}:manifest`, nextPolicy.jsManifest)),
          fetchBinary(publicAsset(nextPolicy.jsWeights), trackDownload(`policy:${policyKey}:js`, nextPolicy.jsWeights)),
        ]);
        const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
        return new RoboRigoPolicy(manifest, weightBytes);
      })()
      : Promise.resolve(null);
    if (["rlJax", "rlJaxMimic"].includes(nextPolicy.mode) && !rlJaxPolicyCache.has(policyKey)) {
      rlJaxPolicyCache.set(policyKey, jsPolicyTask);
      jsPolicyTask.catch(() => rlJaxPolicyCache.delete(policyKey));
    }
    [session, robotAsset, nextRlJaxPolicy] = await Promise.all([sessionTask, robotTask, jsPolicyTask]);
    if (cachedSession) setSelectionProgressStage(tr("策略会话已缓存，正在应用配置"), "apply");
    const outputShape = session.outputMetadata[0].shape;
    if (import.meta.env.DEV) window.__origoPolicyMetadata = { input: session.inputMetadata, output: session.outputMetadata, policyKey };
    if (nextPolicy.mode === "supermimic") {
      const historyInput = session.inputMetadata.find((input) => input.shape.at(-2) === nextPolicy.historyLength && input.shape.at(-1) === nextPolicy.inputSize);
      const goalInput = session.inputMetadata.find((input) => input !== historyInput && input.shape.at(-1) === nextPolicy.goalSize);
      if (!historyInput || !goalInput || outputShape.at(-1) !== robots[robotKey].jointNames.length) {
        throw new Error(tr("SuperMimic 策略输入输出维度与机器人配置不匹配"));
      }
      nextPolicy.historyInputName = historyInput.name;
      nextPolicy.goalInputName = goalInput.name;
    } else if (nextPolicy.mode === "bridge") {
      const historyInput = session.inputMetadata.find((input) => input.shape.at(-1) === nextPolicy.inputSize * nextPolicy.historyLength);
      const goalInput = session.inputMetadata.find((input) => input !== historyInput && input.shape.at(-1) === nextPolicy.goalSize);
      if (!historyInput || !goalInput || outputShape.at(-1) !== robots[robotKey].jointNames.length) {
        throw new Error(tr("Bridge 策略输入输出维度与机器人配置不匹配"));
      }
      nextPolicy.historyInputName = historyInput.name;
      nextPolicy.goalInputName = goalInput.name;
    } else if (nextPolicy.mode === "m1EduTracking") {
      const historyInput = session.inputMetadata.find((input) => input.shape.at(-1) === nextPolicy.inputSize);
      const goalInput = session.inputMetadata.find((input) => input !== historyInput && input.shape.at(-1) === nextPolicy.goalSize);
      if (!historyInput || !goalInput || outputShape.at(-1) !== robots[robotKey].jointNames.length) {
        throw new Error(tr("M1 动作跟踪策略输入输出维度与机器人配置不匹配"));
      }
      nextPolicy.historyInputName = historyInput.name;
      nextPolicy.goalInputName = goalInput.name;
    } else {
      const inputShape = session.inputMetadata[0].shape;
      if (inputShape.at(-1) !== nextPolicy.inputSize || outputShape.at(-1) !== robots[robotKey].jointNames.length) {
        throw new Error(tr("策略输入输出维度与机器人配置不匹配"));
      }
    }
    if (changeRobot) {
      setSelectionProgressStage(tr("正在解析机器人网格并构建物理模型"), "build");
      // 物理模型只吃碰撞网格：先编译 MuJoCo，折痕法线同时在 worker 里算（换机型时同样并行）。
      // 碰撞网格内联进 MJCF（physics-inline.js），不再逐件 addBuffer。
      vfs = new mujoco.MjVFS();
      // 交给 MuJoCo 的是剔除纯视觉网格后的 MJCF；渲染网格走 meshes.bin。
      // 先把旧模型释放再建新模型：两套高面数网格场景同时在 WASM 堆里会撞 2 GB 上限（Cannot enlarge memory）。
      createMujocoModel(compileReadyXml(robotAsset.physicsXml, robotAsset.meshes), terrainBoxes().length, vfs, robots[robotKey], nextPolicy, { releaseFirst: true });
      robotVfs?.delete?.(); robotVfs = vfs; vfs = null;
      baseSceneXml = robotAsset.physicsXml;
      baseSceneMeshes = robotAsset.meshes;
      activeScenePath = scenePath;
      lastAppliedTerrain = JSON.parse(JSON.stringify(terrainState));
      // 折痕法线：worker 算完就接过来（失败则 buildRobot 回退主线程同步算）。
      await robotAsset.creased?.task;
      visual = buildRobot(robotAsset);
      // 物理模型已切换；即使后续策略步骤失败，降级姿态也要对应新机器人。
      activeRobotKey = robotKey;
      disposeRobot(robot);
      robot.add(visual.group);
      applyAppearance(robot, currentAppearance(), { environment: view.environment() });
      bodyNodes.clear();
      visual.nodes.forEach((node, name) => bodyNodes.set(name, node));
      measureRobotDragScale(robotKey);
      visual = null;
      view.camera.position.fromArray(robots[robotKey].camera);
      view.orbit.target.set(0, 0, robots[robotKey].target);
    }
    if (["supermimic", "rlJaxMimic"].includes(nextPolicy.mode)) {
      setSelectionProgressStage(tr("正在准备动作跟踪资源"), "download");
      await prepareSuperMimicAssets(nextPolicy, robotAsset || await robotPackage(robotKey), trackDownload);
    }
    if (nextPolicy.mode === "bridgeMotion") {
      setSelectionProgressStage(tr("正在加载 {0} 动作参考", robots.bridge.label), "download");
      await prepareBridgeMotionAssets(nextPolicy, robotAsset || await robotPackage(robotKey), trackDownload);
    } else if (nextPolicy.mode === "m1EduTracking") {
      setSelectionProgressStage(tr("正在加载 {0} 动作参考", robots.m1Edu.label), "download");
      await prepareM1TrackingAssets(nextPolicy, robotAsset || await robotPackage(robotKey), trackDownload);
    } else {
      bridgeMotionClip = null;
      bridgeMotionClipRaw = null;
      if (nextPolicy.mode !== "m1EduTracking") m1TrackClip = null;
    }
    policySession = session; session = null;
    rlJaxPolicy = nextRlJaxPolicy;
    activeRobotKey = robotKey; activePolicyKey = policyKey; activePolicy = nextPolicy;
    simulation.action = new Float32Array(robots[robotKey].jointNames.length);
    userControls.controllerState.keyboardKeys.clear(); userControls.resetJoysticks(); simulation.command.fill(0);
    userControls.configureCommandControls(); userControls.recomputeCommand();
    setComparisonMode(["supermimic", "rlJaxMimic", "bridgeMotion", "m1EduTracking"].includes(nextPolicy.mode));
    if (["supermimic", "rlJaxMimic"].includes(nextPolicy.mode)) {
      $("motionClip").value = referenceClip?.id && referenceCatalog.clips.some((clip) => clip.id === referenceClip.id) ? referenceClip.id : referenceCatalog.clips[0].id;
      referenceClip = referenceCatalog.clips.find((clip) => clip.id === $("motionClip").value);
      syncMotionChips();   // 恢复上次那段动作后，胶囊的高亮要跟着对齐。
    } else if (nextPolicy.mode !== "bridgeMotion") {
      referenceClip = null; if (referenceGhost) referenceGhost.visible = false;
    }
    $("policy").title = ""; // 加载提示用完就撤；不挂策略 note（那是训练 / 选型工程记录，悬停弹出来对体验没用）
    $("trackerViewport").setAttribute("aria-label", tr("{0} MuJoCo 策略仿真画面", robots[robotKey].name));
    $("actionValues").setAttribute("aria-label", tr("当前 {0} 维动作输出", simulation.action.length));
    reset({ notify: false });
    cameraFollowVerticalOffset = view.orbit.target.z - rootLinkNode(bodyNodes).position.z;
    renderTerrain(); telemetry.drawActionChart();
    setStatus(tr("物理引擎已就绪"), "ready");
    if (!quiet) finishSelectionProgress();
  } catch (error) {
    // 原地重建撞上 WASM 堆上限（多次切换后碎片化）：退回整页重载，至少能恢复到可用状态。
    if (changeRobot && /Cannot enlarge memory|bad_alloc|out of memory/i.test(String(error?.message || error))) {
      const url = new URL(location.href);
      url.searchParams.set("robot", robotKey);
      url.searchParams.set("policy", policyKey);
      location.replace(url.toString());
      return;
    }
    // rlJax 策略的会话是 JS 前向的桩对象，没有 release()；把它当成 ONNX 会话去调用会把真正的加载错误遮掉。
    if (session && typeof session.release === "function" && !policySessionCache.has(policyKey)) await session.release();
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
      setStatus(tr("策略加载失败 · 已保持待机姿态"), "error");
      setNotice(classifySimulatorError(error).hint, true);
      return;
    }
    setStatus(tr("加载失败：{0}", error.message || error), "error");
    throw error;
  } finally {
    $("robotModel").value = activeRobotKey;
    populatePolicies(activeRobotKey, activePolicyKey);
    // 记住当前选择：刷新或换场景重载后能回到同一套机器人与策略。
    {
      const url = new URL(location.href);
      url.searchParams.set("robot", activeRobotKey);
      url.searchParams.set("policy", activePolicyKey);
      history.replaceState(null, "", url.toString());
    }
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
  if (el) el.textContent = tr("进球 {0}", goalCount);
  const board = $("scoreValue");
  if (board) board.textContent = String(goalCount);
}

// 记分牌只在球场出现：窄屏上 OSD 那行是隐藏的，比分得有自己的位置。
function syncScoreBoard() {
  const board = $("scoreBoard");
  if (board) board.hidden = terrainState.kind !== "football";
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
  setNotice(tr("进球！第 {0} 球，场地已复位。", goalCount), false);
  // 挑战先结算：挑战成功时它自己放彩带和通关音，不再叠一层进球横幅。
  if (!challenges.onGoal(x > 0 ? 1 : -1)) {
    sound.goal();
    celebrate.goal(goalCount);
  }
}

// notify=false 用于"开机加载 / 切地形 / 切策略 / 自动复位"这些内部调用：
// 那时界面正在展示它们自己的提示，再弹一句"已复位"只会让人以为哪里出错了。
function reset({ notify = true } = {}) {
  userControls.clearWalkTarget();
  if (!model || !data || !activePolicy) return;
  mujoco.mj_resetData(model, data);
  simulation.referenceFrame = 0;
  fall.reset(); // 复位后是站着的：倒地状态与推倒冲量一起清掉
  shove.active = false;
  shove.cooldownUntil = 0; // 仿真时间被 mj_resetData 归零，冷却截止时间必须跟着清，否则复位后好一阵子都推不倒
  const chip = $("fallHud");
  if (chip) chip.hidden = true;
  if (["supermimic", "rlJaxMimic"].includes(activePolicy.mode) && referenceClip) {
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
    if (activePolicy.mode === "rlJaxMimic") {
      // 原生 NPZ 与训练 MJCF 使用同一机体和坐标，不做 SuperMimic 的跨模型落地补偿。
      referenceAnchor = [0, 0, 0];
    } else {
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
    }
  } else if (activePolicy.mode === "m1EduTracking" && m1TrackClip) {
    // 出生姿态直接取参考首帧：关节绝对角 + 首帧机身高度 + 只含倾斜的根四元数。
    // 策略按参考帧闭环，若从默认站姿起步，第一拍就得把腿瞬间掰到舞蹈起始姿态。
    const start = m1TrackSpawn(m1TrackClip);
    data.qpos[0] = 0;
    data.qpos[1] = 0;
    data.qpos[2] = start.height + .02;
    [data.qpos[3], data.qpos[4], data.qpos[5], data.qpos[6]] = start.quaternion;
    start.jointPosition.forEach((value, index) => { data.qpos[jointAddresses[index].qpos] = value; });
    data.qvel.fill(0);
    settleSpawnHeight();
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
  simulation.m1TrackHistory.fill(0);
  simulation.bridgeHistory.fill(0);
  simulation.supermimicHistory = [];
  simulation.bridgeWalkFrames = [];
  simulation.firstSuperMimicObservation = [];
  simulation.firstSuperMimicGoal = [];
  policyRuntime.reset();
  telemetry.reset?.();
  robotDrag = null;
  hideDragUi();
  dragState.appliedBody = -1;
  view.orbit.enabled = true;
  simulation.elapsed = 0;
  odometer = 0; odometerX = null; odometerY = null;
  simulationLifecycle.rebase();
  invalidateCameraFollow(); // 机器人被放回原点：相机直接跟过去，不要用 0.2 s 滑回去
  mujoco.mj_forward(model, data);
  snapshotPose(); // 复位后"上一步"就是当前状态，否则第一拍渲染会从复位前的位姿插值过来
  updateRobot();
  // 重置会清掉 walkTarget / 里程 / 历史，上一条"已设定行走目标"就不成立了，必须换掉。
  if (notify) setNotice(tr("已复位，站位、时间、里程都清零了。"), false);
  if (["supermimic", "rlJaxMimic", "bridgeMotion"].includes(activePolicy.mode)) updateReferenceScene(true);
}

const bodyTransformScratch = new THREE.Matrix4();
const prevQuatScratch = new THREE.Quaternion();
const curQuatScratch = new THREE.Quaternion();
// 上一步的全身位姿快照（xpos / xmat）：物理按 50 Hz 的固定周期走，画面刷新率是另一回事，
// 不插值的话机器人、跟随相机、脚下光池和阴影都只能一格一格跟着物理拍跳——
// 在 60/120 Hz 屏幕上就是整片场地在抖。渲染时按调度相位在"上一步"与"当前步"之间插值。
let prevXpos = null;
let prevXmat = null;
function snapshotPose() {
  if (!data?.xpos || !data?.xmat) return;
  if (!prevXpos || prevXpos.length !== data.xpos.length || !prevXmat || prevXmat.length !== data.xmat.length) {
    prevXpos = new Float64Array(data.xpos.length);
    prevXmat = new Float64Array(data.xmat.length);
  }
  prevXpos.set(data.xpos);
  prevXmat.set(data.xmat);
}
function updateRobotFromData(targetData, nodes, alpha = 1) {
  if (!model || !targetData) return;
  // 只有主仿真数据才有"上一步"快照；参考虚影等直接用最新状态。
  const blend = alpha < 1 && targetData === data && prevXpos?.length === targetData.xpos.length && prevXmat?.length === targetData.xmat.length ? alpha : 1;
  for (const [name, node] of nodes) {
    // body id 在模型重建前不变，缓存后避免每帧按名字查 embind 表。
    const id = node.userData.bodyId ?? (node.userData.bodyId = model.body(name).id);
    const positionOffset = id * 3;
    if (blend >= 1) {
      node.position.fromArray(targetData.xpos, positionOffset);
    } else {
      const xpos = targetData.xpos;
      node.position.set(
        prevXpos[positionOffset] + (xpos[positionOffset] - prevXpos[positionOffset]) * blend,
        prevXpos[positionOffset + 1] + (xpos[positionOffset + 1] - prevXpos[positionOffset + 1]) * blend,
        prevXpos[positionOffset + 2] + (xpos[positionOffset + 2] - prevXpos[positionOffset + 2]) * blend,
      );
    }
    const matrix = targetData.xmat;
    const offset = id * 9;
    node.quaternion.setFromRotationMatrix(bodyTransformScratch.set(
      matrix[offset], matrix[offset + 1], matrix[offset + 2], 0,
      matrix[offset + 3], matrix[offset + 4], matrix[offset + 5], 0,
      matrix[offset + 6], matrix[offset + 7], matrix[offset + 8], 0,
      0, 0, 0, 1,
    ));
    if (blend < 1) {
      prevQuatScratch.setFromRotationMatrix(bodyTransformScratch.set(
        prevXmat[offset], prevXmat[offset + 1], prevXmat[offset + 2], 0,
        prevXmat[offset + 3], prevXmat[offset + 4], prevXmat[offset + 5], 0,
        prevXmat[offset + 6], prevXmat[offset + 7], prevXmat[offset + 8], 0,
        0, 0, 0, 1,
      ));
      node.quaternion.slerpQuaternions(prevQuatScratch, curQuatScratch.copy(node.quaternion), blend);
    }
  }
}

function updateRobot(alpha = 1) {
  updateRobotFromData(data, bodyNodes, alpha);
  updateRobotFromData(data, propNodes, alpha);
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
    $("motionName").textContent = bridgeMotionTitle || bridgeMotionClip.title;
    return;
  }
  if (activePolicy?.mode === "m1EduTracking") {
    // M1 没有参考虚影（参考只在策略的 goal 里），但铭牌要如实走时间、显示动作名。
    if (referenceGhost) referenceGhost.visible = false;
    if (m1TrackClip) {
      const frame = Math.min(simulation.referenceFrame, m1TrackClip.frames - 1);
      $("motionClock").textContent = `${(frame / m1TrackClip.fps).toFixed(2)} s`;
      $("motionName").textContent = m1TrackTitle;
    }
    return;
  }
  if (!["supermimic", "rlJaxMimic"].includes(activePolicy?.mode) || !referenceClip || !referenceData || !referenceGhost) {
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

// ── 手势速度：区分"牵着走"与"猛拽" ────────────────────────────────────────────
// 用 120 ms 窗口内的位移算速度，而不是相邻两个事件的瞬时速度：
// 按下后紧跟着的那一下移动往往只隔几毫秒，瞬时速度会虚高到几千 px/s，慢拖也被判成猛拽。
const GESTURE_WINDOW_MS = 120;
const gesture = { samples: [], speed: 0 };

/** 指针移动 → 手势速度（px/s）。窗口里只有按下那一下时还判断不了，返回 0。 */
function trackGestureSpeed(event) {
  const now = performance.now();
  const samples = gesture.samples;
  samples.push({ t: now, x: event.clientX, y: event.clientY });
  while (samples.length > 2 && now - samples[0].t > GESTURE_WINDOW_MS) samples.shift();
  const first = samples[0];
  const span = (now - first.t) / 1000;
  gesture.speed = span > 0.02
    ? Math.hypot(event.clientX - first.x, event.clientY - first.y) / span
    : 0;
}

/** 手势够快就在抓取点上打一个推倒冲量；已经在倒、冷却中、机型不支持时什么都不做。 */
function maybeShove() {
  if (!dragState.shove || !robotDrag || !data || shove.active) return;
  if (data.time < shove.cooldownUntil || fall.phase !== "up") return;
  const bodyId = robotDrag.bodyId;
  if (bodyId <= 0) return;
  // 力臂 = 抓取点离地高度：抓得越高越容易倒，抓在腿上就推不倒。
  robotDrag.object.localToWorld(shovePoint.copy(robotDrag.local));
  const force = shoveForce({ speed: gesture.speed, lever: shovePoint.z, weight: dragState.weight });
  if (!(force > 0)) return;
  if (startShove({ object: robotDrag.object, local: robotDrag.local, bodyId, direction: robotDrag.vector, force })) {
    setNotice(tr("推倒！看它自己站起来。"), false);
  }
}

// ── 倒地 / 起身反馈 ───────────────────────────────────────────────────────────
function paintFallHud(state, seconds = 0) {
  const chip = $("fallHud");
  if (!chip) return;
  const text = $("fallHudText");
  const clock = $("fallHudClock");
  const count = $("fallHudCount");
  chip.dataset.state = state;
  chip.hidden = false;
  if (state === "down") {
    if (text) text.textContent = tr("倒地 · 等它自己站起来");
    if (clock) clock.textContent = "0.0 s";
    if (count) count.hidden = true;
    return;
  }
  if (text) text.textContent = tr("自己站起来了");
  if (clock) clock.textContent = `${seconds.toFixed(1)} s`;
  const { falls } = fall.stats;
  if (count) { count.textContent = tr("第 {0} 次", falls); count.hidden = falls < 2; }
  window.clearTimeout(fallHudTimer);
  fallHudTimer = window.setTimeout(() => { chip.hidden = true; }, 2600);
}

/** 每个物理拍调用：竖直度掉下去算倒，连续站直才算起来，两头各给一次反馈。 */
function trackFall() {
  if (!data) return;
  const event = fall.update(robotUpDot(), data.time);
  if (!event) return;
  if (event.type === "fell") {
    sound.fall();
    paintFallHud("down");
    return;
  }
  sound.stand();
  paintFallHud("up", event.seconds);
  // 这一下正好把「推倒再起身」打通了：结算卡自己会说话，不再叠一条提示。
  if (!challenges.onStand?.()) setNotice(tr("它自己站起来了，用时 {0} 秒。", event.seconds.toFixed(1)), false);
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
    setNotice(tr("拖动足球：松手即落位。"), false);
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
  // 力值读数贴在箭头末端（参考站 PHYSICS 模式把"力有多大"直接写在画面上，而不是只给一根箭头）。
  const readout = document.createElement("div");
  readout.className = "drag-readout";
  readout.hidden = true;
  $("trackerViewport").append(readout);
  dragReadout = readout;
  const tip = new THREE.Vector3();
  const dragDirection = new THREE.Vector3(1, 0, 0);
  /** 箭头 + 读数：箭头从"当前抓取点"出发（机器人被拽走时不能留在原地），长度 = 力比例 × 机身量级。 */
  updateDragUi = () => {
    if (!robotDrag) return;
    const ratio = dragRatio(robotDrag.pixels);
    robotDrag.object.localToWorld(dragGrabPoint.copy(robotDrag.local));
    const length = robotDrag.vector.length();
    if (length > 1e-4) dragDirection.copy(robotDrag.vector).divideScalar(length);
    // 箭头与读数都按"实际施加的力"画：速度限幅 / 稳定性保护把力收掉时，箭头要跟着变短，
    // 否则画面上会挂着一根并没有施加的力。物理拍还没算过（刚开始拖）时先用手势比例。
    const full = dragState.forcePerWeight * dragState.weight;
    const applied = dragState.appliedForce > 0 ? dragState.appliedForce : ratio * full;
    const appliedRatio = full > 0 ? Math.min(1, applied / full) : ratio;
    const arrowLength = appliedRatio * dragState.arrowMax;
    const scale = dragState.arrowMax / DRAG_ARROW_LIMIT;
    dragArrow.position.copy(dragGrabPoint);
    dragArrow.setDirection(dragDirection);
    dragArrow.setLength(Math.max(arrowLength, 1e-3), Math.min(.13 * scale, Math.max(arrowLength, 1e-3)), .07 * scale);
    dragArrow.visible = appliedRatio > 0;
    const perWeight = dragState.weight > 0 ? applied / dragState.weight : 0;
    readout.innerHTML = `<b>${applied.toFixed(1)}</b> N<small>${perWeight.toFixed(2)}×${tr("体重")}${dragState.guardMode === 1 ? tr(" · 已收力") : dragState.guardMode === 2 ? tr(" · 倒地") : dragState.limited ? tr(" · 限速") : ""}</small>`;
    const bounds = canvas.getBoundingClientRect();
    tip.copy(dragGrabPoint).addScaledVector(dragDirection, arrowLength).project(view.camera);
    readout.style.left = `${(tip.x * .5 + .5) * bounds.width}px`;
    readout.style.top = `${(-tip.y * .5 + .5) * bounds.height}px`;
    readout.hidden = ratio <= 0;
  };
  // 被抓零件 → MuJoCo body id：沿节点树往上找最近的具名连杆（bodyNodes 以 MJCF body 名做键）。
  const robotBodyIdOf = (object) => {
    for (let node = object; node && node !== robot; node = node.parent) {
      if (!node.name || !bodyNodes.has(node.name)) continue;
      try {
        const id = model.body(node.name)?.id;
        if (Number.isInteger(id) && id > 0) return id;
      } catch { /* 名字对不上就继续往上找 */ }
    }
    return -1;
  };
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !data || !dragAllowed()) return;
    const hit = robotHit(event);
    if (!hit) return;
    dragPlane.setFromNormalAndCoplanarPoint(view.camera.getWorldDirection(new THREE.Vector3()), hit.point);
    const start = pointOnDragPlane(new THREE.Vector3());
    if (!start) return;
    robotDrag = {
      start,
      vector: new THREE.Vector3(),
      object: hit.object,
      // 抓取点记在被抓零件的局部系里：外力作用点要跟着零件一起动。
      local: hit.object.worldToLocal(hit.point.clone()),
      bodyId: robotBodyIdOf(hit.object),
      // 力的大小只看屏幕拖拽距离（与相机远近无关），方向取世界向量。
      screenX: event.clientX,
      screenY: event.clientY,
      pixels: 0,
    };
    dragState.appliedForce = 0;
    dragState.guardMode = 0;
    dragState.limited = false;
    view.orbit.enabled = false;
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = "grabbing";
    // 手势速度从按下这一刻开始算：慢拖 = 牵着走，猛拽 = 推倒它。
    gesture.samples = [{ t: performance.now(), x: event.clientX, y: event.clientY }];
    gesture.speed = 0;
    setNotice(dragState.shove ? tr("拖动 = 牵着走；抓着上半身猛拽一下 = 推倒它，它会自己站起来。") : tr("拖动 = 持续施力：拉得越远力越大，松手即停。"), false);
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
    robotDrag.vector.copy(end).sub(robotDrag.start);
    robotDrag.pixels = Math.hypot(event.clientX - robotDrag.screenX, event.clientY - robotDrag.screenY);
    trackGestureSpeed(event);
    maybeShove();
    updateDragUi();
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  const release = (event) => {
    if (!robotDrag) return;
    const pulled = robotDrag.pixels > 4;
    robotDrag = null;
    applyDragForce(); // robotDrag 已空：把上一拍施过力的连杆归零，暂停时也不会留残余外力
    dragState.appliedForce = 0;
    dragState.guardMode = 0;
    dragState.limited = false;
    hideDragUi();
    view.orbit.enabled = true;
    if (event && canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    canvas.style.cursor = "";
    // 复位按钮的位置随断点变：桌面端在底部主控条，窄屏收进右上角「更多」——文案要说真实位置。
    if (pulled) setNotice(dragState.shove ? tr("已停止施力。倒了它会自己站起来。") : tr("已停止施力。倒了按{0}「复位」。", libMedia.matches ? tr("底部") : tr("右上角「更多」里的")), false);
    else setNotice(tr("这是推它一下，不是搬运。"), false);
    event?.preventDefault();
    event?.stopImmediatePropagation();
  };
  canvas.addEventListener("pointerup", release, true);
  canvas.addEventListener("pointercancel", release, true);
}

// 单拍任务：调度循环按固定周期调用，调试钩子也能逐拍手动推进（逐帧渲染演示视频用）。
// 两条路径共用同一份逻辑，所以手动推进时的物理、策略与倒地判定与实时运行完全一致。
const simulationStep = async (isCurrent) => {
    if (userControls.walkTarget) userControls.recomputeCommand();
    applyDragForce();
    snapshotPose(); // 记下这一步之前的全身位姿，渲染插值用
    const inferStart = performance.now();
    if (!await policyRuntime.step(isCurrent) || !isCurrent()) return;
    lastInferMs = performance.now() - inferStart;
    pushInferSample(lastInferMs);
    for (let index = 0; index < physicsStepsPerPolicy; index += 1) {
      policyRuntime.applyControl(index);
      mujoco.mj_step(model, data);
    }
    simulation.elapsed = data.time;
    challenges.tick(actualPolicyDt); // 挑战计时走仿真时间：慢放与暂停都不算偷时间
    trackFall(); // 倒地 / 起身判定：推倒之后策略自己站起来，这里只负责认出来并给反馈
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
    if (["supermimic", "rlJaxMimic"].includes(activePolicy.mode)) {
      simulation.referenceFrame += 1;
      if (simulation.referenceFrame >= referenceClip.frames) {
        reset({ notify: false });
        setNotice(tr("参考动作播放完毕，已回到起点。"));
      }
    }
    if (activePolicy.mode === "bridgeMotion" && bridgeMotionClip) {
      // 契约 boundary: clamp —— 播到末帧就保持，不回到起点。
      simulation.referenceFrame = Math.min(simulation.referenceFrame + 1, bridgeMotionClip.frames - 1);
    }
    if (activePolicy.mode === "m1EduTracking" && m1TrackClip) {
      simulation.referenceFrame = Math.min(simulation.referenceFrame + 1, m1TrackClip.frames - 1);
    }
    if (data.qpos[2] < -0.2) {
      reset({ notify: false });
      setNotice(tr("跑出场地了，已自动复位。"));
    }
};

const simulationLifecycle = createSimulationLifecycle({
  document,
  getContext: getRuntimeContext,
  period: () => (actualPolicyDt * 1000) / simSpeed,
  step: simulationStep,
  onError: (error) => {
    setStatus(tr("运行失败：{0}", error.message), "error");
    setNotice(error.message, true);
  },  onStateChange: (running, reason) => {
    $("start").textContent = reason === "hidden" || reason === "suspended" ? tr("继续") : running ? tr("暂停") : tr("开始");
    // 恢复运行时必须把暂停文案撤掉，否则会出现"按钮是暂停、状态写着已暂停"的自相矛盾。
    if (running) setStatus(tr("物理引擎已就绪"), "ready");
    else if (reason === "hidden") setStatus(tr("已自动暂停（回到本页会自动继续）"), "ready");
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
  // 物理拍与画面刷新不同步：按调度相位在"上一步"与"当前步"之间插值，画面才不会一格一格跳。
  updateRobot(simulationLifecycle.phase());
  // 球速一帧之内突然跳起来 = 被踢到了：给一声闷响（阈值与限频都在 sound.kick 里）。
  if (ballAddress && data) {
    const speed = Math.hypot(data.qvel[ballAddress.dof], data.qvel[ballAddress.dof + 1], data.qvel[ballAddress.dof + 2]);
    if (speed - lastBallSpeed > 0.9) sound.kick();
    lastBallSpeed = speed;
  }
  // 挑战期间开了演示：演示会自己满场跑，关卡计数就不可信了，直接作废。
  if (demo?.running && challenges.running) challenges.abort();
  // 倒地计时跟着渲染帧走：倒地时那行提示上的读数要一直跳，不能等物理拍。
  if (fall.phase !== "up" && data) {
    const clock = $("fallHudClock");
    if (clock) clock.textContent = `${Math.max(0, data.time - fall.fellAt).toFixed(1)} s`;
  }
  // 挑战追踪条在场时，倒地提示要让到它下面（竖屏手机上两者都在顶部这一带）。
  if (challenges.running !== fallChipUnderChallenge) {
    fallChipUnderChallenge = challenges.running;
    $("fallHud")?.classList.toggle("under-challenge", fallChipUnderChallenge);
  }
  // 姿态同步后量一次真实身高（脚底到头顶），量完刷新机型轨上的数字。
  if (pendingHeightKey && ++pendingHeightFrames >= 3) measureStandingHeight(pendingHeightKey);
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
  } else if (rootBody && cameraFollowEnabled) {
    cameraFollow.now = now;
    followRobot(view.camera, view.orbit, rootBody.position, cameraFollowVerticalOffset, cameraFollow);
  } else {
    invalidateCameraFollow(); // 跟随关着（平移 / 第一人称）：下次打开时直接对齐，别从旧位置滑过来
  }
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
    const hzText = simulation.running ? `${Math.round(measuredHz)} HZ` : tr("暂停");
    $("osdHz").textContent = hzText;
    $("devHz").textContent = simulation.running ? `${Math.round(measuredHz)} Hz` : tr("暂停");
    $("devInferMs").textContent = `${inferPercentile(0.5).toFixed(1)} ms`;
    $("devInferMs").title = tr("推理 p50 {0} / p95 {1} ms（近 {2} 次）", inferPercentile(0.5).toFixed(2), inferPercentile(0.95).toFixed(2), inferSamples.length);
    // 收起态也保留关键摘要：控制=当前指令+高度，遥测=Hz/推理/接触。
    if (data) {
      $("libControlSummary").innerHTML = `vx <b>${simulation.command[0].toFixed(2)}</b> vy <b>${simulation.command[1].toFixed(2)}</b> ω <b>${simulation.command[2].toFixed(2)}</b> ${tr("高")} <b>${data.qpos[2].toFixed(2)}m</b>`;
      $("libTelemetrySummary").innerHTML = `<b>${simulation.running ? `${Math.round(measuredHz)}Hz` : tr("暂停")}</b> ${tr("推理")} <b>${inferPercentile(0.5).toFixed(1)}ms</b> ${tr("接触")} <b>${data.ncon ?? 0}</b>`;
    }
    $("osdDist").textContent = tr("路程 {0} m", odometer.toFixed(1));
    $("osdTier").textContent = effectiveTier().toUpperCase();
    $("inputMode").textContent = lastInput ? ({ keyboard: tr("键盘"), touch: tr("触屏"), mouse: tr("鼠标"), pen: tr("触控笔"), gamepad: tr("手柄") })[lastInput] || lastInput : tr("自动");
    if (lens.isEnabled()) {
      const { vertical, max, contacts, comHeight, weight } = lens.stats;
      const share = weight > 0 ? tr(" · {0}% 体重", Math.round((vertical / weight) * 100)) : "";
      $("lensVertical").textContent = `${vertical.toFixed(0)} N${share}`;
      $("lensMax").textContent = `${max.toFixed(0)} N`;
      $("lensCom").textContent = `${comHeight.toFixed(2)} m`;
      $("lensContacts").textContent = String(contacts);
    }
  }
  // 第一人称的机位由 lookAt 直接给定，OrbitControls 每帧 update 会把镜头
  // 重新对准 orbit.target（机器人），结果就是"从机器人身上往回看"。
  if (cameraPreset !== "fpv") view.orbit.update();
  lens.update();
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
$("motionClip").onchange = () => applyMotionClip();
async function applyMotionClip() {
  const trackingMode = activePolicy?.mode;
  if (selectionBusy || !["supermimic", "rlJaxMimic", "bridgeMotion", "m1EduTracking"].includes(trackingMode)) return;
  // 换动作前仿真在跑就接着跑：否则点了「舞蹈」画面不动，用户还得再按一次「开始」。
  const wasRunning = simulation.running;
  let resume = false;
  setSelectionBusy(true);
  try {
    await stopSimulation();
    if (trackingMode === "bridgeMotion") {
      setSelectionProgressStage(tr("正在加载 {0} 动作参考", robots.bridge.label), "download");
      await loadBridgeMotionClip(activePolicy, $("motionClip").value, trackDownload);
    } else if (trackingMode === "m1EduTracking") {
      setSelectionProgressStage(tr("正在加载 M1 动作参考"), "download");
      await loadM1TrackClip(activePolicy, $("motionClip").value, trackDownload);
    } else {
      referenceClip = referenceCatalog.clips.find((clip) => clip.id === $("motionClip").value);
      if (!referenceClip) throw new Error(tr("未找到所选 SuperMimic 动作轨迹"));
    }
    syncMotionChips();
    reset({ notify: false });
    resume = wasRunning;
  } catch (error) {
    setNotice(error.message || String(error), true);
  } finally {
    setSelectionBusy(false);
  }
  if (resume) startSimulation();
}

// 「表演」一键入口：Mini3 四动作。跨机型时原地重建场景（见文件顶部注释），再走动作下拉那条链路。
async function playShow(motionId) {
  const motion = policies.bridgeMotion?.motions?.find((entry) => entry.id === motionId);
  if (!motion) return;
  challenges.abort();
  if (activeRobotKey !== "bridge" || activePolicyKey !== "bridgeMotion") {
    if (selectionBusy) return;
    try {
      await loadSelection("bridge", "bridgeMotion");
    } catch {
      return;
    }
  }
  // 同一台机器人：走动作下拉那条现成链路（带忙碌锁与进度提示），放完再保证仿真在跑。
  $("motionClip").value = motion.id;
  await applyMotionClip();
  if (!simulation.running) startSimulation();
  setNotice(tr("表演：{0}（{1} 秒）。想自己走，切回「速度跟踪」。", motion.title, motion.seconds));
}

async function requestSimulatorFullscreen() {
  if (document.fullscreenElement || !document.documentElement.requestFullscreen) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: "hide" });
  } catch {
    setNotice(tr("这个浏览器没给全屏权限，页面里照常能用。"), true);
  }
}

$("start").onclick = async () => {
  if (selectionBusy || !policySession) return;
  // 全屏由 HUD 的全屏按钮显式控制，不在「开始/继续」里隐式触发：
  // 之前这里用 !simulation.running 判定「首次启动」，会把「继续」（页面隐藏后自动暂停）
  // 也当成首次启动，导致点「继续」偶发进入全屏。
  if (simulation.running) {
    void stopSimulation();
    $("start").textContent = tr("继续");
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

// 借鉴 Lucen Worlds 的 IA：舞台全幅，四个库（外观 / 场景 / 控制 / 遥测）收进右侧标签面板，
// 一次只显示一页签、可整体收起；移动端退回底部 tab + 抽屉。
const libMedia = matchMedia("(min-width: 980px)");

const chrome = createChrome({ $, desktop: () => libMedia.matches });
const libs = { appearance: $("libAppearance"), scene: $("libScene"), control: $("libControl"), telemetry: $("libTelemetry"), challenge: $("libChallenge") };
let activeLib = null;
const PANEL_KEY = "zeroth-simulator-panel";
let panelTab = "appearance";
let panelOpen = true;
try {
  const saved = JSON.parse(localStorage.getItem(PANEL_KEY) || "null");
  if (saved && libs[saved.tab]) { panelTab = saved.tab; panelOpen = saved.open !== false; }
} catch { /* 隐私模式下忽略 */ }
const persistPanel = () => {
  try { localStorage.setItem(PANEL_KEY, JSON.stringify({ tab: panelTab, open: panelOpen })); } catch { /* 忽略 */ }
};

// 折叠（库头上的 −/+）已移除：桌面端由页签切换，移动端由底部 tab 切换。
function syncSetupTabs() {
  for (const tab of document.querySelectorAll("#setupTabs [data-lib]")) {
    const on = tab.dataset.lib === activeLib;
    tab.classList.toggle("on", on);
    tab.setAttribute("aria-expanded", String(on));
  }
}
const SHEET_TITLES = { appearance: tr("外观"), scene: tr("场景"), control: tr("控制"), telemetry: tr("遥测"), challenge: tr("挑战") };
function renderDrawer() {
  const drawer = $("setupDrawer");
  drawer.hidden = activeLib === null;
  // 舞台上的浮层（输入 / 视角药丸、摇杆）要跟着让位，样式里按这个类收起它们。
  $("scene").classList.toggle("drawer-open", activeLib !== null);
  for (const [key, node] of Object.entries(libs)) {
    node.hidden = false;
    if (key !== activeLib) $("dock").append(node);
  }
  $("cmdPanel").hidden = true;
  $("monitorPanel").hidden = true;
  if (activeLib) {
    $("sheetBody").append(libs[activeLib]);
    $("sheetTitle").textContent = SHEET_TITLES[activeLib] ?? "";
    if (activeLib === "control") { $("wbCmdSlot").append($("cmdPanel")); $("cmdPanel").hidden = false; }
    if (activeLib === "telemetry") { $("wbTelemetrySlot").append($("monitorPanel")); $("monitorPanel").hidden = false; telemetry.drawActionChart(); }
  } else {
    $("scene").append($("cmdPanel"), $("monitorPanel"));
  }
  syncScenePresets();
  syncStageInset();
}
// 桌面端面板：一次只显示当前页签；控制 / 遥测的浮动面板跟着页签显隐。
function syncPanel() {
  $("dock").classList.toggle("collapsed", !panelOpen);
  $("panelToggle").setAttribute("aria-expanded", String(panelOpen));
  $("panelToggle").setAttribute("aria-label", panelOpen ? tr("收起面板") : tr("展开面板"));
  for (const tab of document.querySelectorAll("#panelTabs [data-lib]")) {
    const on = tab.dataset.lib === panelTab;
    tab.classList.toggle("on", on);
    tab.setAttribute("aria-selected", String(on));
  }
  for (const [key, node] of Object.entries(libs)) node.hidden = key !== panelTab;
  $("cmdPanel").hidden = panelTab !== "control";
  $("monitorPanel").hidden = panelTab !== "telemetry";
  if (panelTab === "telemetry") telemetry.drawActionChart();
  syncScenePresets();
}
function openPanelTab(key, { persist = true } = {}) {
  if (!libs[key]) return;
  panelTab = key;
  panelOpen = true;
  syncPanel();
  if (persist) persistPanel();
}
function layoutLibs() {
  const desktop = libMedia.matches;
  $("dock").hidden = !desktop;
  $("setupTabs").hidden = desktop;
  if (desktop) {
    activeLib = null;
    $("setupDrawer").hidden = true;
    const body = document.querySelector("#dock .panel-body");
    for (const node of Object.values(libs)) body.append(node);
    $("wbCmdSlot").append($("cmdPanel"));
    $("wbTelemetrySlot").append($("monitorPanel"));
    syncPanel();
  } else {
    renderDrawer();
    syncSetupTabs();
  }
  syncStageInset();
  layoutChrome();
}

// 舞台取景：桌面端两侧浮层宽度相近，机器人留在视口正中；
// 移动端上下都有东西压着（顶栏 + 摇杆 + 页签，或打开的底部抽屉），
// 把投影主点往上挪，让机器人落在"真正看得见的那块区域"中央 ——
// 换配色 / 调参数时机器人不会被抽屉盖住。setViewOffset 只改投影矩阵，不重建缓冲。
// 引导卡在移动端压在顶栏下面，占掉上半屏：把这段高度算进"上方被占"，机器人会自己挪到卡片下面，
// 矮竖屏（320x568 / 360x640）才不会整只被卡片盖住。高度取欢迎卡（最高的一步），全程不抖。
let guideOpen = false;
let guideInset = 0;
document.addEventListener("onboarding:layout", (event) => {
  const { open, height } = event.detail;
  if (open && !guideOpen) guideInset = Math.round(height);
  if (!open) guideInset = 0;
  guideOpen = open;
  syncStageInset();
});

function syncStageInset() {
  let px = 0;
  let py = 0;
  if (!libMedia.matches) {
    const drawer = $("setupDrawer");
    const sheetOpen = activeLib !== null && !drawer.hidden;
    const top = topBar.getBoundingClientRect().bottom + 44 + guideInset;
    const landscape = matchMedia("(max-height: 480px)").matches;
    if (sheetOpen && landscape) {
      // 横屏抽屉贴右侧：按宽度让出舞台。
      px = drawer.offsetWidth;
    } else {
      const bottom = sheetOpen
        ? drawer.offsetHeight
        : $("setupTabs").offsetHeight + (document.querySelector(".virtual-joystick")?.offsetHeight ?? 0) + 54;
      py = Math.max(0, Math.round(bottom - top));
    }
  }
  document.documentElement.style.setProperty("--rail-w", "0px");
  view?.setStageInset?.(px, py);
}

const layoutChrome = chrome.layout;
rail.buildRobotList();
window.addEventListener("resize", () => { syncStageInset(); });
for (const tab of document.querySelectorAll("#setupTabs [data-lib]")) {
  tab.onclick = () => { activeLib = activeLib === tab.dataset.lib ? null : tab.dataset.lib; renderDrawer(); syncSetupTabs(); };
}
// 抽屉的 × 收起。点舞台不再收起抽屉：抽屉现在只占下半屏、机器人还看得见，
// 边调参数边转镜头是正常用法（换配色时尤其需要）。
$("sheetClose").onclick = () => { activeLib = null; renderDrawer(); syncSetupTabs(); };
// 抽屉头的拖拽收起（Material 3 底部抽屉的常规手势）：只认头部，不抢抽屉内容的滚动。
// 竖屏向下拖、横屏向右拖（抽屉贴右侧），位移超过 48px 松手即收起。
{
  const head = document.querySelector(".sheet-head");
  let drag = null;
  head.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button")) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    head.setPointerCapture?.(event.pointerId);
  });
  head.addEventListener("pointerup", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag = null;
    const landscape = matchMedia("(max-height: 480px)").matches;
    if ((landscape ? dx : dy) > 48) { activeLib = null; renderDrawer(); syncSetupTabs(); }
  });
  head.addEventListener("pointercancel", () => { drag = null; });
}
for (const tab of document.querySelectorAll("#panelTabs [data-lib]")) {
  tab.onclick = () => openPanelTab(tab.dataset.lib);
}
$("panelToggle").onclick = () => { panelOpen = !panelOpen; syncPanel(); persistPanel(); };
// 引导需要某一页签时由 onboarding.js 发事件切换（不写偏好）。
document.addEventListener("onboarding:panel", (event) => openPanelTab(event.detail, { persist: false }));
libMedia.addEventListener("change", layoutLibs);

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
    // 三个色点取"主色 / 下肢 / 细节"：皮肤里没有 legs/arms 这两个组（用的是 thigh/upperArm），
    // 原来三个点永远同色；缩略图加载失败时它就是唯一的配色信息。
    const tones = [baseColor, skin.groups?.thigh?.color || baseColor, skin.groups?.details?.color || skin.groups?.head?.color || baseColor]
      .map((color) => `<i style="background:${color}"></i>`).join("");
    const finishLabel = FINISH_LABELS[skin.finish] || "";
    card.innerHTML = `<span class="swatch"><span class="tones">${tones}</span><img class="thumb" alt="" loading="lazy" decoding="async" src="${publicAsset(`previews/${activeRobotKey}/${skin.id}.png`)}" onerror="this.remove()"></span><span class="nm">${tr(skin.title)}${finishLabel ? `<em>${finishLabel}</em>` : ""}</span>`;
    // 不挂 title：卡片上已经写着「赤金 金属漆」，再弹一层只会多一份噪音（内部代号更不该露给用户）。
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
// 主控条上的「场景」下拉：与面板里的图卡是同一份状态，改它等于点对应图卡。
const sceneQuick = $("sceneQuick");
function syncScenePresets() {
  for (const button of presetButtons) button.classList.toggle("active", button.dataset.scenePreset === terrainState.kind);
  if (sceneQuick) sceneQuick.value = terrainState.kind;
  syncScoreBoard();
}
if (sceneQuick) {
  sceneQuick.onchange = () => {
    const button = presetButtons.find((candidate) => candidate.dataset.scenePreset === sceneQuick.value);
    if (button) button.click();
  };
}
for (const button of presetButtons) {
  button.onclick = async () => {
    if (selectionBusy || !baseSceneXml) return;
    challenges.abort(); // 换场景等于换关卡，进行中的挑战作废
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
  applyAppearance(robot, currentAppearance(), { environment: view.environment() });
  syncAppearanceCards();
}
buildAppearanceCards();

// ---- 自主演示：只做"下目标 / 换球衣 / 读状态"，不碰策略内部 ----
// 走的是和双击地面同一条链路（把世界坐标投到屏幕，再交给 setWalkTarget），
// 所以演示里看到的行走就是用户自己双击时的行走，不会另开一套假动作。
const demoProject = (x, y) => {
  const rect = view.renderer.domElement.getBoundingClientRect();
  const point = new THREE.Vector3(x, y, 0).project(view.camera);
  return {
    clientX: rect.left + (point.x * 0.5 + 0.5) * rect.width,
    clientY: rect.top + (0.5 - point.y * 0.5) * rect.height,
  };
};
demo = createDemo({
  ready: () => Boolean(data && model && activePolicy),
  walking: () => Boolean(userControls.walkTarget),
  clearWalk: () => userControls.clearWalkTarget(),
  walkTo: (x, y) => {
    const at = demoProject(x, y);
    userControls.setWalkTarget({
      button: 0, clientX: at.clientX, clientY: at.clientY, preventDefault() {}, stopPropagation() {},
    });
  },
  nextSkin: () => {
    const keys = Object.keys(APPEARANCE_SKINS);
    setAppearance(keys[(keys.indexOf(appearancePreference) + 1) % keys.length]);
  },
});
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
  invalidateCameraFollow(); // 镜头被摆回默认构图：下一帧直接对齐机器人，不要低通滑过去
  view.orbit.update();
}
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
    setNotice(tr("第一人称：拖动画面转头，松手 1.2 秒后自动回正。"), false);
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
  setNotice(tr("截图已保存。"));
};
$("topManual").onclick = () => onboarding.open();
// 物理透镜：把接触力与质心画回场景（与"影棚"视图共用同一套 HUD）。
const lens = createPhysicsLens({
  scene: view.scene,
  getRobot: () => robot,
  getContext: () => (mujoco && model && data ? { mujoco, model, data } : null),
});
$("hudLens").onclick = () => {
  const on = lens.setEnabled(!lens.isEnabled());
  $("hudLens").setAttribute("aria-pressed", String(on));
  $("lensPanel").hidden = !on;
  if (!on) setNotice(tr("物理透镜已关闭。"));
  else setNotice(tr("物理透镜：橙色箭头是接触力，黑点是质心。"));
};
// 主题：默认深色舞台，可切浅色。首屏由 index.html 的内联脚本先落定，这里只负责切换与记忆。
const THEME_KEY = "zeroth-simulator-theme";
// 舞台是暗场还是明亮场地：地形重画时要跟着走（renderTerrain 会重设地面颜色）。
let stageDark = true;
const applyTheme = (theme) => {
  const next = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem(THEME_KEY, next); } catch { /* 隐私模式下忽略 */ }
  const label = next === "light" ? tr("切换到深色舞台") : tr("切换到浅色");
  $("hudTheme").title = label;
  $("hudTheme").setAttribute("aria-label", label);
  // 舞台跟着主题走：深色是暗场（机器人是主角），浅色是原来的明亮场地。
  stageDark = next === "dark";
  view.setStageTheme(stageDark);
  if (model) renderTerrain();
};
$("hudTheme").onclick = () => applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
applyTheme(document.documentElement.dataset.theme);

// 语言：中文 / English。切换会整页重载（界面是命令式逐块更新的，局部重绘会漏），启动屏正好盖住。
const langButton = $("hudLang");
if (langButton) {
  // 按钮显示的是「对方语言」的名字：切换后要跟着换，不走 DOM 翻译层（那两句不在字典里）。
  const applyLangLabel = () => {
    const label = otherLangLabel();
    langButton.textContent = label.text;
    langButton.title = label.title;
    langButton.setAttribute("aria-label", label.title);
  };
  applyLangLabel();
  langButton.onclick = () => setLang(isEnglish() ? "zh" : "en");
  onLangChange(applyLangLabel);
}

// ---- 可玩性层：仿真速度 / 声音 ----
// 慢放只缩放"两次策略拍之间的墙钟间隔"，策略与物理的步长都不变，所以步态不会变形。
const speedChip = $("speedChip");
function applySimSpeed(speed) {
  simSpeed = speed;
  if (!speedChip) return;
  speedChip.textContent = `${speed}×`;
  speedChip.dataset.speed = speed < 1 ? "slow" : "normal";
  speedChip.title = tr("仿真速度：点一下在 1× / 0.5× / 0.25× 之间切换（当前 {0}×）", speed);
}
speedChip?.addEventListener("click", () => {
  const next = SIM_SPEEDS[(SIM_SPEEDS.indexOf(simSpeed) + 1) % SIM_SPEEDS.length];
  applySimSpeed(next);
  setNotice(next < 1 ? tr("慢放 {0}×：物理按 {1} 倍速推进。", next, next) : tr("已回到正常速度。"));
});
applySimSpeed(1);

const soundButton = $("hudSound");
function applySound(on) {
  if (!soundButton) return;
  soundButton.setAttribute("aria-pressed", String(on));
  soundButton.title = tr("声音：{0}", on ? tr("开") : tr("关"));
}
soundButton?.addEventListener("click", () => {
  const on = sound.setEnabled(!sound.enabled);
  applySound(on);
  if (on) sound.blip();
});
applySound(sound.enabled);
// 浏览器要求先有用户手势才能出声：第一次按下时把 AudioContext 建起来。
const unlockSound = () => {
  sound.unlock();
  window.removeEventListener("pointerdown", unlockSound, true);
  window.removeEventListener("keydown", unlockSound, true);
};
window.addEventListener("pointerdown", unlockSound, true);
window.addEventListener("keydown", unlockSound, true);
// 遥测「复制」已移除：桌面端不需要导出状态 JSON 的入口。
// 库行/底栏高度回写 CSS 变量，让画布与浮层让出空间。
// 桌面端 dock 已经变成右侧文字列（不再吃掉垂直空间），--dock-h 必须回 0，
// 否则左下/右下的浮层会被推到视口外面。
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--dock-h", "0px");
  document.documentElement.style.setProperty("--tabs-h", `${libMedia.matches ? 0 : $("setupTabs").offsetHeight}px`);
}).observe($("dock"));
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--tabs-h", `${libMedia.matches ? 0 : $("setupTabs").offsetHeight}px`);
  syncStageInset();
}).observe($("setupTabs"));
// 「输入」「视角」浮层要贴在虚拟摇杆上方，摇杆高度随断点变化，实测后回写变量。
const joystickProbe = document.querySelector(".virtual-joystick");
const syncJoystickHeight = () => {
  document.documentElement.style.setProperty("--joy-h", `${joystickProbe?.offsetHeight ?? 0}px`);
  syncStageInset();
};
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
  if (userControls.walkTarget) { userControls.clearWalkTarget(); userControls.recomputeCommand(); setNotice(tr("目标已取消。"), false); }
  if (!libMedia.matches && activeLib !== null) { activeLib = null; renderDrawer(); syncSetupTabs(); }
});
userControls.install();

setBootStage(tr("$ 正在获取物理引擎与机器人资源"), "engine");
$("robotModel").disabled = $("policy").disabled = true;
// 引擎与机器人资源并行下载：wasm 编译（CPU）期间网格（网络）已经在路上，
// 线上跨洋链路实测把下载段从 5.7 s 压到 ~4 s。
const robotAssetTask = prepareRobotAsset(activeRobotKey);
robotAssetTask.catch(() => {}); // 引擎先失败时不让它变成未处理拒绝；真正的错误仍在 loadRobotOnly 里抛出
initializeMujoco()
  .then(() => {
    // 引擎与机器人包都落地了，接下来是纯 CPU 的模型构建：把策略侧的下载挪到这段时间里跑。
    warmPolicyAssets();
    return loadRobotOnly(activeRobotKey, robotAssetTask);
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
        scenePointToClient: (x, y, z = -.002) => {
          const point = new THREE.Vector3(x, y, z).project(view.camera);
          const bounds = view.renderer.domElement.getBoundingClientRect();
          return { x: bounds.left + (point.x + 1) * bounds.width / 2, y: bounds.top + (1 - point.y) * bounds.height / 2, depth: point.z };
        },
        // 拾取诊断（仅 dev）：在屏幕点上跑一遍"地形 + 障碍"的全量射线（含棱线），报告命中类型与落点。
        // 双击导航只认网格（见 user-controls.js），这里保留全量是为了能对照"棱线会不会劫持落点"。
        pickAt: (clientX, clientY) => {
          updatePointer({ clientX, clientY });
          return raycaster.intersectObjects(terrainVisual.children, true).slice(0, 6).map((hit) => ({
            type: hit.object.type,
            distance: Number(hit.distance.toFixed(3)),
            point: hit.point.toArray().map((value) => Number(value.toFixed(3))),
          }));
        },
        walkTarget: () => userControls.walkTarget,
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
        // 逐拍推进（仅 dev）：演示视频逐帧渲染用，一次调用推进 count 个策略周期（50 Hz 时每拍 0.02 s）。
        stepFrames: async (count = 1) => {
          for (let index = 0; index < count; index += 1) await simulationStep(() => true);
          return { elapsed: simulation.elapsed, time: data.time, running: simulation.running };
        },
        // 速度指令（仅 dev）：演示视频按脚本下发，等价于摇杆位置。渲染循环在没有手柄时不会重算指令，
        // 所以这里写入的值会一直保持，直到下一次调用。
        setCommand: (command = []) => {
          const [vx = 0, vy = 0, yaw = 0] = command;
          simulation.command[0] = vx;
          simulation.command[1] = vy;
          simulation.command[2] = yaw;
          return [...simulation.command];
        },
        // 挑战（仅 dev）：审计与自测用，直接开挑战 / 喂进球 / 读状态。
        challenge: {
          start: (id) => challenges.start(id),
          abort: () => challenges.abort(),
          goal: (side = 1) => challenges.onGoal(side),
          state: () => ({ running: challenges.running, activeId: challenges.activeId }),
        },
        celebrate: (count = 1) => { celebrate.goal(count); return { count }; },
        simSpeed: () => simSpeed,
        // 拖拽力度标定（仅 dev）：临时覆盖当前机器人的 forcePerWeight / maxSpeed，标定完刷新页面即恢复配置值。
        setDragForcePerWeight: (value) => {
          const numeric = Number(value);
          if (!Number.isFinite(numeric) || numeric < 0) return dragState.forcePerWeight;
          dragState.forcePerWeight = numeric;
          return dragState.forcePerWeight;
        },
        setDragMaxSpeed: (value) => {
          const numeric = Number(value);
          if (!Number.isFinite(numeric) || numeric < 0) return dragState.maxSpeed;
          dragState.maxSpeed = numeric;
          return dragState.maxSpeed;
        },
        setDragStabilize: (value) => {
          dragState.stabilize = Boolean(value);
          return dragState.stabilize;
        },
        setDragFallenForce: (value) => {
          const numeric = Number(value);
          if (!Number.isFinite(numeric) || numeric < 0) return dragState.fallenForcePerWeight;
          dragState.fallenForcePerWeight = numeric;
          return dragState.fallenForcePerWeight;
        },
        setDragTilt: (full, taper) => {
          const fullValue = Number(full);
          const taperValue = Number(taper);
          if (Number.isFinite(fullValue)) dragState.tiltFull = fullValue;
          if (Number.isFinite(taperValue)) dragState.tiltTaper = taperValue;
          return { tiltFull: dragState.tiltFull, tiltTaper: dragState.tiltTaper };
        },
        // 机身竖直度（机身 z 轴 · 世界 up）：1 = 站直，0 = 躺平。标定拖拽力度时用来判断"什么时候开始倒"。
        robotTilt: () => {
          if (!data || !model) return null;
          let root = 1;
          while (model.body_parentid[root] > 0) root = model.body_parentid[root];
          return data.xmat[root * 9 + 8];
        },
        // 根连杆位置（世界系，米）：倒地 / 起身实验里用来把屏幕点对到机器人身上。
        robotPose: () => (data ? { x: data.qpos[0], y: data.qpos[1], z: data.qpos[2] } : null),
        dragState: () => ({ ...dragState }),
        // 倒地 / 起身状态（标定与自测用）：phase = up / down / rising；shoves = 推倒冲量触发次数。
        fallState: () => ({ phase: fall.phase, fellAt: fall.fellAt, shoves: shoveCount, ...fall.stats }),
        // 推倒冲量（标定与自测用）：在机身正上方 height 处、朝 (dirX, dirY) 方向打一个力偶。
        shove: ({ height = .62, dirX = 1, dirY = 0, speed = 4000, seconds = SHOVE_SECONDS, torqueImpulse = SHOVE_TORQUE_IMPULSE, couple = SHOVE_COUPLE } = {}) => {
          if (!data || !model) return null;
          robotUpDot(); // 顺带把根连杆 id 缓存进 dragState.rootBody
          const bodyId = dragState.rootBody;
          const node = rootLinkNode(bodyNodes);
          if (!(bodyId > 0) || !node) return { ok: false, reason: "no-root" };
          const local = node.worldToLocal(new THREE.Vector3(data.qpos[0], data.qpos[1], height));
          const force = shoveForce({ speed, lever: height, weight: dragState.weight, seconds, torqueImpulse });
          if (!(force > 0)) return { ok: false, reason: "force", force, weight: dragState.weight };
          const ok = startShove({ object: node, local, bodyId, direction: { x: dirX, y: dirY }, force, couple, seconds });
          return { ok, force, seconds, torqueImpulse, couple, height, weight: dragState.weight };
        },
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
        policyState: () => ({ key: activePolicyKey, quat: Array.from(data.qpos.slice(3, 7)), mode: activePolicy.mode, input: activePolicy.inputSize, goalInput: activePolicy.goalSize || 0, output: simulation.action.length, base: Array.from(data.qpos.slice(0, 3)), q: jointAddresses.map(a => data.qpos[a.qpos]), command: [...simulation.command], actions: [...simulation.action], firstAction: simulation.actionHistory[0] || [], obs: Array.from(policyRuntime.diagnostics().observation), goal: Array.from(policyRuntime.diagnostics().goal), firstObs: simulation.firstSuperMimicObservation, firstGoal: simulation.firstSuperMimicGoal, obsSize: policyRuntime.diagnostics().observation.length, goalSize: policyRuntime.diagnostics().goal.length, reference: referenceClip ? Array.from(motionFrame(referenceClip, simulation.referenceFrame)) : [], ctrl: Array.from(data.ctrl), motion: referenceClip?.id || null, frame: simulation.referenceFrame, elapsed: simulation.elapsed, comparison: $("scene").classList.contains("comparison-active"), walkTarget: userControls.walkTarget ? { ...userControls.walkTarget } : null }),
      };
    }
    setBootStage(tr("[完成] 场景已就绪"), "done");
    renderLoopActive = true;
    startRenderLoop();
    requestAnimationFrame(revealScene);
    // 场景已可见；策略继续在后台加载，期间不弹"切换"遮罩。
    $("start").disabled = true;
    $("start").title = tr("策略仍在加载，稍候即可开始");
    setStatus(tr("场景已就绪 · 策略正在后台加载"));
    return loadSelection(activeRobotKey, activePolicyKey, { quiet: true });
  })
  .then(() => {
    policyReadyResolve?.();
    if (policySession) {
      $("start").title = "";
      setStatus(tr("物理引擎已就绪"), "ready");
    } else {
      $("start").title = tr("策略加载失败，请重新选择策略重试");
    }
    // 换机型 / 换场景开挑战时整页重载过：URL 里带着要接着开的挑战，这里起跑。
    // 用完就清掉参数，否则刷新一次又会重开同一关。
    const pendingChallenge = new URLSearchParams(location.search).get("challenge");
    if (pendingChallenge) {
      const url = new URL(location.href);
      url.searchParams.delete("challenge");
      history.replaceState(null, "", url);
      if (policySession) challenges.start(pendingChallenge);
    }
  })
  .catch((error) => {
    policyReadyResolve?.();
    setNotice(error.message || String(error), true);
    showFatalError(error);
  });

simulationLifecycle.installVisibilityHandler();

// 引导走完后给一次"以后去哪儿找"的提示；跳过时不打扰。
document.addEventListener("onboarding:finish", () => {
  setNotice(tr("五步都做完了。想再看一遍，点{0}。", libMedia.matches ? tr("顶栏的「操作说明」") : tr("右上角「更多」里的「说明」")));
});

// 全屏图标：进入 / 退出各一套内联 SVG（与 HUD 其它图标同一套描边风格；像素体里没有 ⤡）。
const FULLSCREEN_ENTER_ICON = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>';
const FULLSCREEN_EXIT_ICON = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>';

function syncFullscreenButtons() {
  const active = Boolean(document.fullscreenElement);
  // 工具菜单已删除，全屏只剩右上角那个图标，不再有隐藏/显示菜单项。
  // HUD 里的全屏按钮是同一个开关：图标/提示随状态切换，再点一次即退出。
  const hudFullscreen = $("hudFullscreen");
  const label = active ? tr("退出全屏") : tr("全屏显示");
  hudFullscreen.title = label;
  hudFullscreen.setAttribute("aria-label", label);
  hudFullscreen.setAttribute("aria-pressed", String(active));
  hudFullscreen.innerHTML = active ? FULLSCREEN_EXIT_ICON : FULLSCREEN_ENTER_ICON;
}

document.addEventListener("fullscreenchange", syncFullscreenButtons);
syncFullscreenButtons();
// 全屏只剩右上角那个图标（#hudFullscreen），工具菜单已删除。
