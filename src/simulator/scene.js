// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    创建 Simulator 的 Three.js 场景、相机、渲染器、光照与地面。
 *    场景使用 Z 轴向上，与 MuJoCo 模型保持一致。
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

import { TERRAIN_AREA } from "./config.js";

export function createScene(mount) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#eef1ea");
  const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 100);
  camera.up.set(0, 0, 1);
  camera.position.set(1.6, -2.7, 1.25);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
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
  orbit.zoomSpeed = 0.72;

  scene.add(new THREE.HemisphereLight(0xffffff, 0x98a5b1, 2.2));
  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(2, -3, 5);
  key.castShadow = true;
  scene.add(key);

  const floorWidth = TERRAIN_AREA.x * 2;
  const floorDepth = TERRAIN_AREA.x * 2;
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(floorWidth, floorDepth),
    new THREE.MeshStandardMaterial({ color: 0xe4e9e0, roughness: 0.94 }),
  );
  floor.receiveShadow = true;
  floor.position.z = -0.002;
  scene.add(floor);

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
    const width = mount.clientWidth;
    const height = mount.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  if (typeof ResizeObserver === "function") new ResizeObserver(resize).observe(mount);
  else window.addEventListener("resize", resize);
  resize();

  return { scene, camera, renderer, orbit, floor, grid };
}
