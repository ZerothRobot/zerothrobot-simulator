// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    创建 Simulator 的 Three.js 场景、相机、渲染器、光照与地面。
 *    场景使用 Z 轴向上，与 MuJoCo 模型保持一致。
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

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

  scene.add(new THREE.HemisphereLight(0xffffff, 0x98a5b1, 2.2));
  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(2, -3, 5);
  key.castShadow = profile.shadows;
  // 阴影相机原来是默认的 ±5 正交框、512 贴图，而且光源钉在世界原点：
  // 机器人一走远，阴影就被相机边界切掉/拉花（截图里那道黑楔子就是这么来的）。
  // 现在把光源+目标绑在机器人身上（followLight），正交框收到 ±2.6 m、贴图给到 2048。
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -2.6;
  key.shadow.camera.right = 2.6;
  key.shadow.camera.top = 2.6;
  key.shadow.camera.bottom = -2.6;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 18;
  key.shadow.bias = -0.0008;
  key.shadow.normalBias = 0.02;
  scene.add(key);
  const keyTarget = new THREE.Object3D();
  scene.add(keyTarget);
  key.target = keyTarget;
  const LIGHT_OFFSET = new THREE.Vector3(2, -3, 5);
  // 每帧把光源和它的目标点搬到机器人上方/脚下：阴影框永远罩着机器人，
  // 也不再出现"走远了阴影突然消失"。
  const followLight = (position) => {
    if (!position) return;
    keyTarget.position.set(position.x, position.y, 0);
    key.position.set(position.x + LIGHT_OFFSET.x, position.y + LIGHT_OFFSET.y, LIGHT_OFFSET.z);
    keyTarget.updateMatrixWorld();
  };

  // 可见地面 = 物理地面：两者都用 TERRAIN_AREA + GROUND_MARGIN。
  // 这样"看得见的地方都真能走"，不需要额外画什么安全带/警告框，
  // 也不会出现"画面里没地面了却还在走"。
  const floorWidth = (TERRAIN_AREA.x + GROUND_MARGIN) * 2;
  const floorDepth = (TERRAIN_AREA.y + GROUND_MARGIN) * 2;
  // 场地推荐范围（内圈）：起点/障碍布局都在这个范围内。
  const playWidth = TERRAIN_AREA.x * 2;
  const playDepth = TERRAIN_AREA.y * 2;
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(floorWidth, floorDepth),
    // E2：颜色和天空背景（#eef1ea）太接近，平地场景看起来像没渲染；压深一档。
    new THREE.MeshStandardMaterial({ color: 0xd7ded2, roughness: 0.94 }),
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

  const gridStep = .5;
  const gridPositions = [];
  const gridColors = [];
  const axisColor = new THREE.Color(0xb9c2b7);
  const lineColor = new THREE.Color(0xd3d9cf);
  const addGridLine = (x1, y1, x2, y2, color) => {
    gridPositions.push(x1, y1, .001, x2, y2, .001);
    gridColors.push(color.r, color.g, color.b, color.r, color.g, color.b);
  };
  for (let x = -floorWidth / 2; x <= floorWidth / 2 + 1e-6; x += gridStep) {
    addGridLine(x, -floorDepth / 2, x, floorDepth / 2, Math.abs(x) < 1e-6 ? axisColor : lineColor);
  }
  for (let y = -floorDepth / 2; y <= floorDepth / 2 + 1e-6; y += gridStep) {
    addGridLine(-floorWidth / 2, y, floorWidth / 2, y, Math.abs(y) < 1e-6 ? axisColor : lineColor);
  }
  const gridGeometry = new THREE.BufferGeometry();
  gridGeometry.setAttribute("position", new THREE.Float32BufferAttribute(gridPositions, 3));
  gridGeometry.setAttribute("color", new THREE.Float32BufferAttribute(gridColors, 3));
  const grid = new THREE.LineSegments(gridGeometry, new THREE.LineBasicMaterial({ vertexColors: true }));
  scene.add(grid);

  const resize = () => {
    // 以画布容器实测尺寸为准：dock/底栏会压缩 .scene-canvas 高度，
    // 若仍用外层 mount 全高设置缓冲而 CSS 盒更矮，画面会被纵向压扁。
    const width = canvasMount.clientWidth;
    const height = canvasMount.clientHeight;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, dprCap));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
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
    if (shadowsChanged) {
      scene.traverse((node) => {
        if (node.isMesh && node.material) node.material.needsUpdate = true;
      });
    }
    resize();
  };

  return { scene, camera, renderer, orbit, floor, grid, applyQuality, followLight };
}
