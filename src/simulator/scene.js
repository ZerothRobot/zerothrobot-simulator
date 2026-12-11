// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    创建 Simulator 的 Three.js 场景、相机、渲染器、光照与地面。
 *    场景使用 Z 轴向上，与 MuJoCo 模型保持一致。
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import { TERRAIN_AREA } from "./config.js";
import { GROUND_MARGIN } from "./terrain-model.js";
import { QUALITY_PROFILES } from "./quality.js";

export function createScene(mount, profile = QUALITY_PROFILES.full) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#eef1ea");
  const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 100);
  camera.up.set(0, 0, 1);
  camera.position.set(1.6, -2.7, 1.25);
  // AA 是 WebGL 上下文创建属性，按启动档位定死；运行时切档只动 DPR 与阴影。
  const renderer = new THREE.WebGLRenderer({ antialias: profile.aa });
  let dprCap = profile.dpr;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, dprCap));
  renderer.shadowMap.enabled = profile.shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // 色调映射：没有它，高光直接截断，亮部塑料感；Neutral 保留配色本身的色相（球场绿、机身红不被压灰）。
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  // 生产包不读着色器 / 程序日志：getProgramInfoLog 会同步等链接完成，
  // 关掉之后首帧才能吃到 KHR_parallel_shader_compile 的并行编译。开发包保留，便于查着色器错误。
  renderer.debug.checkShaderErrors = import.meta.env?.DEV !== false;
  // 环境光照（IBL）：PBR 材质的高光与暗部补光主要来自环境贴图，
  // 只靠半球光 + 单盏平行光时金属件发灰、机身没有体积感。
  // 贴图按需生成：轻量档（软件渲染/自动降档）不生成，也不参与着色，帧率与改动前一致。
  let environmentTexture = null;
  const ensureEnvironment = () => {
    if (!environmentTexture) {
      const pmrem = new THREE.PMREMGenerator(renderer);
      environmentTexture = pmrem.fromScene(new RoomEnvironment(), .04).texture;
      pmrem.dispose();
    }
    return environmentTexture;
  };
  const canvasMount = document.createElement("div");
  canvasMount.className = "scene-canvas";
  canvasMount.append(renderer.domElement);
  mount.prepend(canvasMount);

  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.target.set(0, 0, 0.38);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.18;
  orbit.rotateSpeed = 0.48;
  orbit.panSpeed = 0.55;
  // 平移用中键拖动：左键旋转、中键平移、滚轮缩放；右键不做任何事（避免上下文菜单抢事件）。
  orbit.enablePan = true;
  orbit.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: null };
  renderer.domElement.addEventListener("contextmenu", (event) => event.preventDefault());
  orbit.zoomSpeed = 0.72;

  // 环境贴图已经提供了基础环境光，半球光只保留少量方向性补光。
  const hemisphere = new THREE.HemisphereLight(0xffffff, 0x98a5b1, 1.05);
  scene.add(hemisphere);
  const key = new THREE.DirectionalLight(0xffffff, 2.15);
  key.position.set(3.5, -0.3, 5);
  key.castShadow = profile.shadows;
  // 阴影相机原来是默认的 ±5 正交框、512 贴图，而且光源钉在世界原点：
  // 机器人一走远，阴影就被相机边界切掉/拉花（截图里那道黑楔子就是这么来的）。
  // 现在正交框收到 ±shadowHalf、贴图给到 2048，并且框默认钉在原点不跟着机器人走（见 followLight）。
  // 框半宽按场景给：足球场 ±3.2 m（罩住球场 + 围挡 + 它们的影子，纹素 3.1 mm），
  // 其余场景 ±5 m（罩住整块 10 x 8 m 场地，纹素 4.9 mm）。setShadowExtent 切换。
  let shadowHalf = 3.2;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -shadowHalf;
  key.shadow.camera.right = shadowHalf;
  key.shadow.camera.top = shadowHalf;
  key.shadow.camera.bottom = -shadowHalf;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 18;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.006;
  scene.add(key);
  const keyTarget = new THREE.Object3D();
  scene.add(keyTarget);
  key.target = keyTarget;
  // 主光从机器人正前方偏右打过来。旧方向 (2,-3,5) 和默认机位几乎同方位：
  // 影子正好躲在机器人身后（默认机位下根本看不见），机身也被拍成正面平光。
  // 方向定死，位置只做平移（平行光平移不改变受光）。
  const LIGHT_OFFSET = new THREE.Vector3(3.5, -0.3, 5);
  // 阴影框的纹素网格：方向固定 → 光空间两轴也是固定的。框万一要跟着机器人平移，
  // 把中心吸附到整纹素，否则静态物体（围挡/球门）的影子每帧都被按亚纹素量重新采样，边缘会跟着机器人"游"。
  const lightZ = LIGHT_OFFSET.clone().normalize();
  const lightX = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), lightZ).normalize();
  const lightY = new THREE.Vector3().crossVectors(lightZ, lightX);
  // 机器人在这个范围内（|x| ≤ lazy.x、|y| ≤ lazy.y）时阴影框钉在原点：整场影子一个纹素都不动，
  // 也不会出现"框边扫到围挡/箱子、影子突然冒出来/消失"；真走出去了才跟着走。
  let shadowLazy = { x: 3.2, y: 2.6 };
  const shadowCenter = new THREE.Vector3();
  const setShadowExtent = (half, lazy) => {
    if (lazy && Number.isFinite(lazy.x) && Number.isFinite(lazy.y)) shadowLazy = { x: lazy.x, y: lazy.y };
    const next = Math.max(1, Number(half) || shadowHalf);
    if (next === shadowHalf) return;
    shadowHalf = next;
    const cam = key.shadow.camera;
    cam.left = -next;
    cam.right = next;
    cam.top = next;
    cam.bottom = -next;
    cam.updateProjectionMatrix();
  };
  // 轮廓光：从相机对侧（+y 后上方）打向机器人，把机身轮廓从背景里"切"出来。
  // 偏冷的白（原来偏青，机身被染出一圈霓虹色）；不投影：多一盏投影灯只会在地面多出一套错位的影子。
  // 压低仰角（旧 ( -2.4, 3.2, 2.2 ) 有 29°）：它不投影，仰角越高地面被它洗得越亮，主光的影子就越淡。
  const rim = new THREE.DirectionalLight(0xdfe9f2, 1.5);
  rim.castShadow = false;
  const rimTarget = new THREE.Object3D();
  scene.add(rim, rimTarget);
  rim.target = rimTarget;
  const RIM_OFFSET = new THREE.Vector3(-2.4, 3.2, 1.2);
  // 布光随「档位 × 主题」定：暗场里机器人是唯一被照亮的主体，强度按机身定；
  // 浅场的地面 / 天穹本身就很亮，同一套强度会把浅色地面推到纯白（过曝、标线糊掉），
  // 所以浅场整体降一档强度 + 曝光，机器人也跟着收一点高光。
  // 地面是被照得最满的面：主光要占到地面照度的六成以上，影子才"落得住"。
  // 之前半球 1.05 + 轮廓光 2.3（不投影）+ 环境 0.5 把主光挤到三成，影子淡到肉眼看不出来。
  // flat（轻量档）没有阴影、没有轮廓光和环境贴图，配比保持原样，不跟着改。
  const LIGHTING = {
    dark: {
      pbr: { hemisphere: .35, key: 2.6, rim: 1.2, env: .3, exposure: 1 },
      flat: { hemisphere: 2.2, key: 2.4, rim: 0, env: 0, exposure: 1 },
    },
    light: {
      pbr: { hemisphere: .5, key: 2.0, rim: .8, env: .26, exposure: .94 },
      flat: { hemisphere: 1.45, key: 1.65, rim: 0, env: 0, exposure: .94 },
    },
  };
  let lightingPbr = null;
  let stageDark = true;
  const applyLighting = (pbr) => {
    const changed = pbr !== lightingPbr;
    lightingPbr = pbr;
    const rig = (stageDark ? LIGHTING.dark : LIGHTING.light)[pbr ? "pbr" : "flat"];
    scene.environment = pbr ? ensureEnvironment() : null;
    scene.environmentIntensity = rig.env;
    rim.visible = pbr;
    hemisphere.intensity = rig.hemisphere;
    key.intensity = rig.key;
    rim.intensity = rig.rim;
    renderer.toneMappingExposure = rig.exposure;
    return changed;
  };
  applyLighting(profile.pbr !== false);
  // 每帧把轮廓光 / 光池 / 光环搬到机器人身上；主光（投影）只在机器人走出阴影框时才动。
  // 机器人在场地内时阴影框钉在原点（静态影子零游动、零 popping）；出界才跟着走，并吸附到整纹素。
  const followLight = (position) => {
    if (!position) return;
    shadowCenter.set(
      Math.min(shadowLazy.x, Math.max(-shadowLazy.x, position.x)),
      Math.min(shadowLazy.y, Math.max(-shadowLazy.y, position.y)),
      0,
    );
    const texel = (2 * shadowHalf) / key.shadow.mapSize.x;
    const u = shadowCenter.dot(lightX);
    const v = shadowCenter.dot(lightY);
    shadowCenter.addScaledVector(lightX, Math.round(u / texel) * texel - u);
    shadowCenter.addScaledVector(lightY, Math.round(v / texel) * texel - v);
    keyTarget.position.copy(shadowCenter);
    key.position.copy(shadowCenter).add(LIGHT_OFFSET);
    keyTarget.updateMatrixWorld();
    rimTarget.position.set(position.x, position.y, 0.3);
    rim.position.set(position.x + RIM_OFFSET.x, position.y + RIM_OFFSET.y, RIM_OFFSET.z);
    rimTarget.updateMatrixWorld();
    pool.position.set(position.x, position.y, 0.004);
    ring.position.set(position.x, position.y, 0.005);
  };

  // 可见地面 = 物理地面：两者都用 TERRAIN_AREA + GROUND_MARGIN。
  // 这样"看得见的地方都真能走"，不需要额外画什么安全带/警告框，
  // 也不会出现"画面里没地面了却还在走"。
  const floorWidth = (TERRAIN_AREA.x + GROUND_MARGIN) * 2;
  const floorDepth = (TERRAIN_AREA.y + GROUND_MARGIN) * 2;
  // 场地推荐范围（内圈）：起点/障碍布局都在这个范围内。
  const playWidth = TERRAIN_AREA.x * 2;
  const playDepth = TERRAIN_AREA.y * 2;
  // 地面细节：一张 512 的程序化贴图，同时当颜色乘子（map）和粗糙度图（roughnessMap 走 G 通道）。
  // 大尺度斑驳 + 细颗粒 + 每 2 m 一道极淡的板缝，让"一块纯色板"变成有质感的台面；
  // 暗场粗糙度压低后，灯条、屏幕和光池会在地面上拖出高光。零资产：只有一次 512² 的像素循环。
  const FLOOR_TILE = 2;
  const floorDetail = (() => {
    const size = 512;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const frame = ctx.createImageData(size, size);
    const px = frame.data;
    const lattice = (x, y) => {
      let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    const valueNoise = (x, y) => {
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      const sx = fx * fx * (3 - 2 * fx);
      const sy = fy * fy * (3 - 2 * fy);
      const a = lattice(x0, y0);
      const b = lattice(x0 + 1, y0);
      const c = lattice(x0, y0 + 1);
      const d = lattice(x0 + 1, y0 + 1);
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const big = valueNoise(x / 72, y / 72) * .6 + valueNoise(x / 19, y / 19) * .4;
        const grain = lattice(x, y) - .5;
        const seam = (x < 2 || y < 2) ? -.035 : 0;
        // 斑驳与颗粒都收到"看不出但能感觉到"的程度：幅度一大，哑光地面就显脏、显油。
        const byte = Math.max(0, Math.min(255, Math.round((.95 + (big - .5) * .07 + grain * .028 + seam) * 255)));
        const i = (y * size + x) * 4;
        px[i] = byte;
        px[i + 1] = byte;
        px[i + 2] = byte;
        px[i + 3] = 255;
      }
    }
    ctx.putImageData(frame, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 4;
    texture.repeat.set(floorWidth / FLOOR_TILE, floorDepth / FLOOR_TILE);
    return texture;
  })();
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(floorWidth, floorDepth),
    // 地面是哑光（specularIntensity = 0）：平行光在掠射角下会在整片远处地面上拖出一大片发白的高光，
    // 轮廓光（+y 侧）尤其明显——相机在机器人后上方朝北看时，暗场地面被洗成浅灰、像起了雾。
    // 那是布光副作用不是质感，所以地面和场地道具一律不吃高光，只留漫反射 + 环境漫射。
    // 既然不吃高光，粗糙度贴图也就没有意义（它只影响高光的形状），只留颜色乘子。
    new THREE.MeshPhysicalMaterial({ color: 0xd7ded2, roughness: 0.94, map: floorDetail, specularIntensity: 0 }),
  );
  floor.receiveShadow = true;
  floor.position.z = -0.002;
  scene.add(floor);

  // 内圈线：只是"推荐活动范围"的视觉参考（障碍和起点都在圈内），
  // 走到线外也不会掉——外面这 1 m 同样是真实地面。
  const borderPoints = [
    new THREE.Vector3(-playWidth / 2, -playDepth / 2, 0.0015),
    new THREE.Vector3(playWidth / 2, -playDepth / 2, 0.0015),
    new THREE.Vector3(playWidth / 2, playDepth / 2, 0.0015),
    new THREE.Vector3(-playWidth / 2, playDepth / 2, 0.0015),
  ];
  const border = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(borderPoints),
    new THREE.LineBasicMaterial({ color: 0xa9b4ab }),
  );
  scene.add(border);

  // 网格只做"距离感"的参考：1 m 一道（原来 0.5 m，线密了远处会起摩尔纹、也抢主体），
  // 颜色比地面只亮一档，坐标轴是再亮一档的中性线。亮线 + 青色坐标轴是上一个十年的科幻风，去掉。
  const gridStep = 1;
  const gridPositions = [];
  const gridColors = [];
  const addGridLine = (x1, y1, x2, y2) => {
    gridPositions.push(x1, y1, .001, x2, y2, .001);
    gridColors.push(0, 0, 0, 0, 0, 0);
  };
  for (let x = -floorWidth / 2; x <= floorWidth / 2 + 1e-6; x += gridStep) {
    addGridLine(x, -floorDepth / 2, x, floorDepth / 2);
  }
  for (let y = -floorDepth / 2; y <= floorDepth / 2 + 1e-6; y += gridStep) {
    addGridLine(-floorWidth / 2, y, floorWidth / 2, y);
  }
  // 网格线是不是坐标轴：逐顶点颜色按主题重画，所以这里记下每条线的"身份"而不是颜色。
  const gridIsAxis = [];
  for (let x = -floorWidth / 2; x <= floorWidth / 2 + 1e-6; x += gridStep) gridIsAxis.push(Math.abs(x) < 1e-6);
  for (let y = -floorDepth / 2; y <= floorDepth / 2 + 1e-6; y += gridStep) gridIsAxis.push(Math.abs(y) < 1e-6);
  const gridGeometry = new THREE.BufferGeometry();
  gridGeometry.setAttribute("position", new THREE.Float32BufferAttribute(gridPositions, 3));
  const gridColorAttribute = new THREE.Float32BufferAttribute(gridColors, 3);
  gridGeometry.setAttribute("color", gridColorAttribute);
  const grid = new THREE.LineSegments(gridGeometry, new THREE.LineBasicMaterial({ vertexColors: true }));
  scene.add(grid);

  // 舞台配色跟随主题。
  // dark 是"墨色摄影棚"：背景近黑（和界面的纯黑面板同族），地平线只抬一档让远处地面有落点；
  // 地面是中深石墨、哑光，网格是 1 m 一道的暗线（坐标轴再亮一档，不带色）。
  // 之前是深蓝底 + 青色霓虹网格 + 墙面灯条 / 大屏 / 货架 / 地面假倒影 + 脚下加色光池：
  // 蓝色霓虹是上一个十年的科幻风，柔光叠在地面上又显得"湿"，和现在黑底像素体的界面语言也不搭。
  // light 是"纸面摄影棚"：背景与界面浅色同族，地面压到中浅灰（白色地面在线性空间会被布光推到过曝）。
  const STAGE_THEMES = {
    dark: {
      background: "#0b0c0e", floor: 0x23262b, floorRoughness: .92, border: 0x2c3037, axis: 0x4b525c, line: 0x353a42,
      fogNear: 14, fogFar: 48, pool: .15, ring: .62,
      skyTop: "#050607", skyHorizon: "#101215", skyBottom: "#07080a",
    },
    light: {
      background: "#e7eaed", floor: 0xd6dade, floorRoughness: .95, border: 0x9aa3ad, axis: 0x8f9aa5, line: 0xc3c9d0,
      fogNear: 22, fogFar: 60, pool: 0, ring: 0,
      skyTop: "#dde2e8", skyHorizon: "#e7eaed", skyBottom: "#dfe4e9",
    },
  };
  // 天穹：一张竖向渐变贴图罩在球内壁上，地平线处最亮。
  // 它替代纯色背景，代价只是一次贴图采样的整屏绘制——没有后处理、没有额外 pass。
  const skyTexture = (top, horizon, bottom) => {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 0, 0, 256);
    gradient.addColorStop(0, top);
    gradient.addColorStop(.46, horizon);
    gradient.addColorStop(.54, horizon);
    gradient.addColorStop(1, bottom);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 4, 256);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  };
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(60, 24, 12),
    new THREE.MeshBasicMaterial({ side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false }),
  );
  dome.renderOrder = -1;
  scene.add(dome);
  const axisScratch = new THREE.Color();
  const lineScratch = new THREE.Color();
  // 地面"光池"：一张加色混合的径向渐变面片，跟着机器人走。
  // 比再加一盏聚光灯便宜得多（不多一路逐像素光照、不多一张阴影贴图），
  // 却能让暗场地面有一圈被照亮的感觉：机器人脚下有落点，远处自然暗下去。
  const poolTexture = (() => {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(.32, "rgba(255,255,255,.46)");
    gradient.addColorStop(.7, "rgba(255,255,255,.1)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  })();
  const pool = new THREE.Mesh(
    new THREE.PlaneGeometry(4.4, 4.4),
    new THREE.MeshBasicMaterial({
      map: poolTexture, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
      depthWrite: false, fog: false, toneMapped: false,
    }),
  );
  pool.position.z = 0.004;
  pool.renderOrder = 1;
  scene.add(pool);
  // 机器人脚下的定位环：一圈实线细环，跟着机器人走（恒定亮度，不呼吸）。
  // 原来是加色混合的柔光环 + 内侧微光——柔光叠在地面上和光池一样显湿，所以改成一条不发光的细线：
  // 它只回答"主体在哪"，不抢光。不参与光照 / 阴影（零额外逐像素成本）。
  const RING_DIAMETER = 1.15;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(RING_DIAMETER / 2 - .014, RING_DIAMETER / 2, 72),
    new THREE.MeshBasicMaterial({
      color: 0x13c7da, transparent: true, opacity: 0,
      depthWrite: false, fog: false, toneMapped: false,
    }),
  );
  ring.position.z = 0.005;
  ring.renderOrder = 2;
  scene.add(ring);

  // ---- 场地围墙：只留一圈会淡出的墙面 ----
  // 墙面只画朝里的一面（FrontSide）：相机转到场外时近处那面被背面剔除，不会挡住机器人。
  // 之前墙上还挂着灯条、遥测大屏、货架指示灯和桁架，地面上拖着假倒影：
  // 大屏和界面里的遥测曲线重复、假倒影让地面显湿、灯条和指示灯把视线从机器人身上引开——全部撤掉，
  // 只留一圈从墙脚向上淡出的暗墙，给远处地面一条能读出来的地平线。
  const arena = new THREE.Group();
  scene.add(arena);
  const WALL_HEIGHT = 4.2;
  const halfX = floorWidth / 2;
  const halfY = floorDepth / 2;
  // 四面墙各自的起点、沿墙方向与朝里方向：这样拼出来的面片法线一律朝里。
  const WALLS = {
    N: { origin: [-halfX, halfY], along: [1, 0], inward: [0, -1], length: floorWidth },
    S: { origin: [halfX, -halfY], along: [-1, 0], inward: [0, 1], length: floorWidth },
    E: { origin: [halfX, halfY], along: [0, -1], inward: [-1, 0], length: floorDepth },
    W: { origin: [-halfX, -halfY], along: [0, 1], inward: [1, 0], length: floorDepth },
  };
  const wallPoint = (wall, u, z, inset = 0) => [
    wall.origin[0] + wall.along[0] * u + wall.inward[0] * inset,
    wall.origin[1] + wall.along[1] * u + wall.inward[1] * inset,
    z,
  ];
  // 把多块四边形攒进一个几何体：整圈墙、全部灯条各只占一次绘制。
  const quadBatch = () => {
    const positions = [];
    const uvs = [];
    return {
      add(p1, p2, p3, p4) {
        positions.push(...p1, ...p2, ...p3, ...p1, ...p3, ...p4);
        uvs.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
      },
      build() {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
        geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
        return geometry;
      },
    };
  };
  const wallQuad = (batch, wall, u0, u1, z0, z1, inset = .03) => {
    batch.add(
      wallPoint(wall, u0, z0, inset), wallPoint(wall, u1, z0, inset),
      wallPoint(wall, u1, z1, inset), wallPoint(wall, u0, z1, inset),
    );
  };
  // 墙面：自下而上从墙脚过渡到墙面本色，顶边淡出成透明，和天穹之间不留硬线。
  const wallTexture = (stops) => {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 256, 0, 0);
    for (const [offset, color] of stops) gradient.addColorStop(offset, color);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 4, 256);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  };
  const wallBatch = quadBatch();
  for (const wall of Object.values(WALLS)) wallQuad(wallBatch, wall, 0, wall.length, 0, WALL_HEIGHT, 0);
  const wallMaterial = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
  arena.add(new THREE.Mesh(wallBatch.build(), wallMaterial));
  let ringBase = 0;
  // 光池：暗场地面中心一圈很淡的提亮，只负责"机器人脚下是亮的"；亮度一高就成了一块湿地板，所以压到几乎看不出。
  // 草皮本身就是被照亮的面，setPoolScale(0) 收掉光池（足球场用），其它场景保持主题值。
  let poolTheme = 0;
  let poolScale = 1;
  const applyPool = () => {
    pool.material.opacity = poolTheme * poolScale;
    pool.visible = pool.material.opacity > 0;
  };
  const setPoolScale = (scale) => {
    const next = Number.isFinite(scale) ? Math.max(0, Math.min(1, scale)) : 1;
    if (next === poolScale) return;
    poolScale = next;
    applyPool();
  };
  // 定位环直径跟着机型身高走（约 2.4 × 身高）：origo 0.40 m → 0.96 m，M1-EDU 0.28 m → 0.67 m。
  const setRingScale = (height) => {
    const diameter = Math.max(.45, Math.min(1.6, (height || .4) * 2.4));
    ring.scale.setScalar(diameter / RING_DIAMETER);
  };
  scene.fog = new THREE.Fog(0x050607, 9, 30);
  const setStageTheme = (dark) => {
    const theme = dark ? STAGE_THEMES.dark : STAGE_THEMES.light;
    // 布光 / 曝光也跟着主题走（浅场不降强度就会过曝），只改 uniform，不需要重编材质。
    stageDark = dark;
    applyLighting(lightingPbr !== false);
    // 雾色 = 天穹地平线色：远处地面正好溶进地平线的辉光里，不会露出一条硬边。
    scene.background.set(theme.skyHorizon);
    scene.fog.color.set(theme.skyHorizon);
    scene.fog.near = theme.fogNear;
    scene.fog.far = theme.fogFar;
    dome.material.map?.dispose();
    dome.material.map = skyTexture(theme.skyTop, theme.skyHorizon, theme.skyBottom);
    dome.material.needsUpdate = true;
    poolTheme = theme.pool;
    applyPool();
    // 定位环恒定亮度：之前每 4 s 呼吸一次（0.6~1.0 倍），用户反馈"场地光影会抖"，
    // 任何随时间变亮变暗的东西都会被抓成抖动，所以去掉呼吸。
    ringBase = theme.ring;
    ring.material.opacity = ringBase;
    ring.visible = ringBase > 0;
    floor.material.color.setHex(theme.floor);
    floor.material.roughness = theme.floorRoughness;
    // 围墙跟着主题走：墙脚比雾色 / 地平线亮一档，远处才有一条能读出来的墙；再往上淡回天色。
    // 暗场的墙不能压到纯黑：相机压低时（表演机位）机器人的头会落在墙面上，黑色机身 / 黑色头部会和纯黑背景糊成一片。
    wallMaterial.map?.dispose();
    wallMaterial.map = dark
      ? wallTexture([[0, "rgba(44,48,55,1)"], [.3, "rgba(30,33,38,1)"], [.72, "rgba(18,20,23,.7)"], [1, "rgba(12,13,15,0)"]])
      : wallTexture([[0, "rgba(196,203,211,1)"], [.45, "rgba(214,220,226,.9)"], [1, "rgba(226,231,236,0)"]]);
    wallMaterial.needsUpdate = true;
    border.material.color.setHex(theme.border);
    axisScratch.setHex(theme.axis);
    lineScratch.setHex(theme.line);
    // 注意：Float32BufferAttribute 构造时会把传入的数组复制一份，所以必须写 attribute.array；
    // 写外层的 gridColors 不会进显存——之前那样写，网格线一直是纯黑（暗场看不出来、浅场是一张黑网）。
    const gridColorArray = gridColorAttribute.array;
    for (let index = 0; index < gridIsAxis.length; index += 1) {
      const color = gridIsAxis[index] ? axisScratch : lineScratch;
      const offset = index * 6;
      gridColorArray[offset] = color.r; gridColorArray[offset + 1] = color.g; gridColorArray[offset + 2] = color.b;
      gridColorArray[offset + 3] = color.r; gridColorArray[offset + 4] = color.g; gridColorArray[offset + 5] = color.b;
    }
    gridColorAttribute.needsUpdate = true;
  };
  setStageTheme(false);

  // 浮层占掉的宽度 / 高度：舞台要"看起来"居中在没被盖住的那块可视区里，
  // 而不是被面板盖住半边。setViewOffset 只是平移投影矩阵的主点（不新建相机、
  // 不改 FOV、不多一次渲染、不重建绘图缓冲），Raycaster 走 projectionMatrixInverse，拾取自动跟着走。
  // 移动端底部抽屉 / 横屏右侧抽屉都用它把机器人顶到看得见的那块区域中央。
  let stageInsetRight = 0;
  let stageInsetUp = 0;
  const resize = () => {
    // 以画布容器实测尺寸为准：dock/底栏会压缩 .scene-canvas 高度，
    // 若仍用外层 mount 全高设置缓冲而 CSS 盒更矮，画面会被纵向压扁。
    const width = canvasMount.clientWidth;
    const height = canvasMount.clientHeight;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, dprCap));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    if (stageInsetRight !== 0 || stageInsetUp !== 0) camera.setViewOffset(width, height, stageInsetRight / 2, stageInsetUp / 2, width, height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  };
  // px：右侧被占掉的宽度（内容整体左移 px/2）；py：底部被占掉的高度（内容整体上移 py/2）。
  // py 允许为负：上方被占得比下方多时（移动端引导卡压在顶栏下面），内容要整体往下挪。
  const setStageInset = (px, py = 0) => {
    const nextX = Math.max(0, Math.round(px || 0));
    const nextY = Math.round(py || 0);
    if (nextX === stageInsetRight && nextY === stageInsetUp) return;
    stageInsetRight = nextX;
    stageInsetUp = nextY;
    resize();
  };
  if (typeof ResizeObserver === "function") new ResizeObserver(resize).observe(canvasMount);
  else window.addEventListener("resize", resize);
  resize();

  const applyQuality = (next) => {
    dprCap = next.dpr;
    const shadowsChanged = renderer.shadowMap.enabled !== next.shadows;
    renderer.shadowMap.enabled = next.shadows;
    key.castShadow = next.shadows;
    // 轻量档没有阴影就不必付 2048 贴图的代价；有阴影时用 2048 保证边缘不发毛。
    const size = next.shadows ? 2048 : 1024;
    if (key.shadow.mapSize.x !== size) {
      key.shadow.mapSize.set(size, size);
      key.shadow.map?.dispose();
      key.shadow.map = null;
    }
    const lightingChanged = applyLighting(next.pbr !== false);
    if (shadowsChanged || lightingChanged) {
      scene.traverse((node) => {
        if (node.isMesh && node.material) node.material.needsUpdate = true;
      });
    }
    resize();
  };

  return {
    scene, camera, renderer, orbit, floor, grid, applyQuality, followLight, setShadowExtent, setStageInset, setStageTheme, setRingScale, setPoolScale,
    // 当前档位可用的环境贴图（轻量档为 null）。机器人材质要显式挂它，
    // 否则 three r163 会用 scene.environmentIntensity 覆盖材质自己的 envMapIntensity。
    environment: () => environmentTexture,
    // 着色器预热：KHR_parallel_shader_compile 可用时驱动会在后台线程编译 / 链接所有程序，
    // 首帧渲染就不必同步等 onFirstUse（实测 1.6 s）。不 await，由调用方让它与别的活重叠。
    warmShaders: () => {
      try {
        // 只发起编译 / 链接，不轮询就绪。compileAsync 的轮询跑在 setTimeout 里，读
        // properties.get(material).currentProgram；预热期间材质一旦被 dispose（重建机器人 / 换外观），
        // get() 会返回空对象，轮询就抛未捕获异常（外层 .catch 接不住）。驱动本来就并行编，
        // 首帧渲染会按需等 onFirstUse，收益不变。
        renderer.compile(scene, camera);
        return Promise.resolve();
      } catch {
        return Promise.resolve(); // 预热失败不影响渲染：首帧会照旧同步编译
      }
    },
  };
}
