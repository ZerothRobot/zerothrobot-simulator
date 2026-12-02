// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    首页 Origo 三维模型查看器。
 *    只允许围绕模型旋转和拖动视角；滚轮缩放仅在指针命中机器人时启用。
 *    页面隐藏或模型离开视口时暂停渲染，返回销毁函数以便语言切换时释放 WebGL 资源。
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";

import { fetchBinary } from "./shared/binary.js";
import { applyTransform, assetUrl, attribute, parseMujocoXml, vector } from "./shared/mjcf.js";

const MODEL_SCENE = "robot/origo/origo.xml";
const MODEL_DIRECTORY = "robot/origo/";
const ROBOT_COLOR = 0xb9d8d0;

let cachedModel = null;

function buildNodeTree(document, meshQueues) {
  const root = new THREE.Group();
  const nodes = new Map();
  function visit(body, parent) {
    const node = new THREE.Group();
    const name = attribute(body, "name");
    nodes.set(name, node);
    applyTransform(node, body);
    parent.add(node);
    for (const geom of body.children) {
      if (geom.tagName !== "geom" || !geom.hasAttribute("mesh")) continue;
      const meshName = attribute(geom, "mesh");
      if (!meshQueues.has(meshName)) meshQueues.set(meshName, []);
      meshQueues.get(meshName).push({ node, geom, scale: vector(attribute(geom, "scale"), 3, [1, 1, 1]) });
    }
    for (const child of body.children) if (child.tagName === "body") visit(child, node);
  }
  for (const body of document.querySelectorAll("worldbody > body")) visit(body, root);
  return { root, nodes };
}

async function loadModel(onPartial) {
  if (cachedModel) {
    onPartial?.(cachedModel);
    return cachedModel;
  }
  const response = await fetch(assetUrl(MODEL_SCENE));
  if (!response.ok) throw new Error(`模型场景加载失败 (${response.status})`);
  const document = parseMujocoXml(await response.text());
  const material = new THREE.MeshStandardMaterial({
    color: ROBOT_COLOR,
    roughness: .46,
    metalness: .22,
    emissive: 0x102b28,
    emissiveIntensity: .22,
  });
  const meshQueues = new Map();
  const { root, nodes } = buildNodeTree(document, meshQueues);
  const model = { group: root, rootNode: nodes.get("base_link"), material };
  onPartial?.(model);

  const loader = new STLLoader();
  const meshEntries = [...document.querySelectorAll("asset > mesh")];
  await Promise.all(meshEntries.map(async (entry) => {
    const name = attribute(entry, "name");
    const file = attribute(entry, "file");
    const placements = meshQueues.get(name) || [];
    if (!placements.length) return;
    const bytes = await fetchBinary(assetUrl(`${MODEL_DIRECTORY}${file}`));
    const geometry = loader.parse(bytes);
    for (const { node, geom, scale } of placements) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.scale.fromArray(scale);
      applyTransform(mesh, geom);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      node.add(mesh);
    }
  }));
  cachedModel = model;
  return model;
}

function showError(container, message) {
  container.classList.remove("is-loading", "is-ready");
  container.dataset.error = message;
}

export async function mountHeroViewer(container) {
  container.replaceChildren();
  container.classList.remove("is-ready");
  container.classList.add("is-loading");
  container.removeAttribute("data-error");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, .01, 20);
  camera.up.set(0, 0, 1);

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch {
    showError(container, "浏览器未启用 WebGL");
    return { destroy() {} };
  }

  const isMobile = window.innerWidth < 800;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, isMobile ? 1.5 : 2));
  renderer.shadowMap.enabled = !isMobile;
  renderer.domElement.setAttribute("aria-hidden", "true");
  container.append(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  // OrbitControls 会把画布 touch-action 设为 none；移动端改为 pan-y，
  // 让纵向手势滚动页面，横向拖动仍交给轨道控制器。
  renderer.domElement.style.touchAction = isMobile ? "pan-y" : "none";
  controls.enableDamping = true;
  controls.dampingFactor = .08;
  controls.target.set(.38, 0, .65);
  controls.minDistance = .75;
  controls.maxDistance = 3.6;
  controls.enablePan = true;
  controls.enableZoom = false;
  controls.screenSpacePanning = true;
  controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
  controls.mouseButtons.MIDDLE = THREE.MOUSE.ROTATE;
  controls.minPolarAngle = Math.PI * .27;
  controls.maxPolarAngle = Math.PI * .68;

  scene.add(new THREE.HemisphereLight(0xe8fff8, 0x0d1513, 2.9));
  const key = new THREE.DirectionalLight(0xd2fff5, 4.4);
  key.position.set(2.4, -2.6, 5.2);
  key.castShadow = !isMobile;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x58cbd1, 2.2);
  rim.position.set(-2.5, 1.5, 3.2);
  scene.add(rim);

  const abort = new AbortController();
  const { signal } = abort;
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clock = new THREE.Clock();
  let robot = null;
  let pivot = null;
  let disposed = false;
  let inView = true;
  let idle = 0;
  let keyboardYaw = 0;
  let frameId = 0;
  let lastHitCheck = 0;

  const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => resize()) : null;
  const visibilityObserver = typeof IntersectionObserver === "function"
    ? new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; }, { threshold: 0 })
    : null;

  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.setViewOffset(width, height, -width * (width < 800 ? .2 : .13), 0, width, height);
    camera.updateProjectionMatrix();
  }

  function attachModel(model) {
    if (disposed) return;
    const scale = isMobile ? .9 : 1.82;
    const rootOffset = model.rootNode.position.clone().multiplyScalar(scale);
    model.group.scale.setScalar(scale);
    model.group.position.copy(rootOffset).multiplyScalar(-1);
    model.material.transparent = isMobile;
    model.material.opacity = isMobile ? .34 : 1;
    model.material.depthWrite = !isMobile;
    const pivotPosition = new THREE.Vector3(isMobile ? .34 : .38, 0, isMobile ? .4 : .55);
    pivot = new THREE.Group();
    pivot.position.copy(pivotPosition);
    pivot.add(model.group);
    scene.add(pivot);
    robot = model.group;
    controls.target.copy(pivotPosition);
    camera.position.copy(pivotPosition).add(new THREE.Vector3(1.12, -2.8, .5));
    controls.update();
  }

  function updateIdle(delta) {
    if (!pivot || reducedMotion) return;
    idle += delta * .13;
    pivot.rotation.z = Math.sin(idle) * .07;
    pivot.rotation.y = Math.sin(idle * .7) * .035 + keyboardYaw;
  }

  function updatePointerHit(event) {
    if (disposed || !robot) return;
    const now = performance.now();
    if (now - lastHitCheck < 40) return;
    lastHitCheck = now;
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObject(robot, true).length > 0;
    controls.enableZoom = hit;
    container.dataset.zoomTarget = hit ? "robot" : "none";
    container.classList.toggle("is-hovering-robot", hit);
  }

  function clearPointerHit() {
    controls.enableZoom = false;
    container.dataset.zoomTarget = "none";
    container.classList.remove("is-hovering-robot");
  }

  renderer.domElement.addEventListener("pointermove", updatePointerHit, { passive: true, signal });
  renderer.domElement.addEventListener("pointerleave", clearPointerHit, { signal });
  renderer.domElement.addEventListener("contextmenu", (event) => event.preventDefault(), { signal });
  container.addEventListener("pointerdown", () => { idle = 0; }, { signal });
  container.addEventListener("keydown", (event) => {
    if (!pivot) return;
    const keys = ["ArrowLeft", "ArrowRight", "Home"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    if (event.key === "ArrowLeft") keyboardYaw -= .12;
    else if (event.key === "ArrowRight") keyboardYaw += .12;
    else keyboardYaw = 0;
    if (reducedMotion) pivot.rotation.y = keyboardYaw;
  }, { signal });

  resizeObserver?.observe(container);
  visibilityObserver?.observe(container);
  resize();

  loadModel(attachModel)
    .then(() => {
      if (disposed) return;
      container.classList.remove("is-loading");
      container.classList.add("is-ready");
    })
    .catch((error) => {
      if (disposed) return;
      showError(container, error.message || "模型加载失败");
    });

  const animate = () => {
    if (disposed) return;
    frameId = requestAnimationFrame(animate);
    if (!inView || document.hidden) return;
    const delta = Math.min(clock.getDelta(), .05);
    updateIdle(delta);
    controls.update();
    renderer.render(scene, camera);
  };
  frameId = requestAnimationFrame(animate);

  return {
    destroy() {
      if (disposed) return;
      disposed = true;
      abort.abort();
      cancelAnimationFrame(frameId);
      resizeObserver?.disconnect();
      visibilityObserver?.disconnect();
      if (robot?.parent) robot.parent.remove(robot);
      pivot?.removeFromParent();
      controls.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      container.classList.remove("is-ready", "is-loading", "is-hovering-robot");
    },
  };
}
