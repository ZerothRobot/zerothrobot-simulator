// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    管理地形编辑、预览、导入导出和应用操作。
 *    场景与物理更新通过 Simulator 回调执行。
 */

import { vector } from "../shared/mjcf.js";

export function createTerrainEditor({ $, THREE, terrainState, terrainLabels, TERRAIN_AREA, isBusy, renderTerrain, applyTerrain, setStatus, setNotice }) {
function terrainCanvasPosition(event) {
  const canvas = $("terrainMap");
  const bounds = canvas.getBoundingClientRect();
  return {
    x: THREE.MathUtils.clamp(((event.clientX - bounds.left) / bounds.width - .5) * TERRAIN_AREA.x * 2, -TERRAIN_AREA.x, TERRAIN_AREA.x),
    y: THREE.MathUtils.clamp((.5 - (event.clientY - bounds.top) / bounds.height) * TERRAIN_AREA.y * 2, -TERRAIN_AREA.y, TERRAIN_AREA.y),
  };
}

function repaintTerrainMap() {
  const canvas = $("terrainMap");
  const context = canvas.getContext("2d");
  const { width, height } = canvas;
  context.clearRect(0, 0, width, height);
  context.fillStyle = terrainState.kind === "flat" ? "#eef1ea" : "#e7eeea";
  context.fillRect(0, 0, width, height);
  context.strokeStyle = "#d5d9d2";
  context.lineWidth = 1;
  for (let x = 0; x <= width; x += width / 10) { context.beginPath(); context.moveTo(x, 0); context.lineTo(x, height); context.stroke(); }
  for (let y = 0; y <= height; y += height / 8) { context.beginPath(); context.moveTo(0, y); context.lineTo(width, y); context.stroke(); }
  if (terrainState.kind === "slope") { context.fillStyle = "#cfded3"; context.fillRect(width * .56, height * .16, width * .29, height * .68); }
  if (terrainState.kind === "stairs") {
    context.fillStyle = "#cfded3";
    for (let index = 0; index < 7; index += 1) context.fillRect(width * (.54 + index * .038), height * .18, width * .034, height * .64);
  }
  terrainState.elements.forEach((element, index) => {
    const x = (element.x / (TERRAIN_AREA.x * 2) + .5) * width;
    const y = (.5 - element.y / (TERRAIN_AREA.y * 2)) * height;
    context.fillStyle = index === terrainState.selected ? "#8fd7df" : "#cfded3";
    context.strokeStyle = index === terrainState.selected ? "#050505" : "#98a59c";
    for (const definition of elementBoxes(element)) {
      const angle = definition.yaw || 0;
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      context.beginPath();
      corners.forEach(([sideX, sideY], corner) => {
        const dx = sideX * definition.sx, dy = sideY * definition.sy;
        const px = ((definition.x + dx * Math.cos(angle) - dy * Math.sin(angle)) / (TERRAIN_AREA.x * 2) + .5) * width;
        const py = (.5 - (definition.y + dx * Math.sin(angle) + dy * Math.cos(angle)) / (TERRAIN_AREA.y * 2)) * height;
        if (corner === 0) context.moveTo(px, py); else context.lineTo(px, py);
      });
      context.closePath(); context.fill(); context.stroke();
    }
    context.beginPath();
    context.arc(x, y, 9, 0, Math.PI * 2);
    context.fillStyle = index === terrainState.selected ? "#050505" : "#1b888f";
    context.fill();
    context.fillStyle = "#fff";
    context.font = "10px system-ui";
    context.textAlign = "center";
    context.fillText(String(index + 1), x, y + 3);
  });
}

function renderTerrainElements() {
  const mount = $("terrainElements");
  mount.replaceChildren(...terrainState.elements.map((element, index) => {
    const row = document.createElement("div");
    row.className = `terrain-element${index === terrainState.selected ? " selected" : ""}`;
    const detail = element.kind === "stairs" ? `${element.stepCount} 阶`
      : element.kind === "stones" ? `${element.columns} × ${element.rows} 株`
        : `${(element.height ?? terrainState.height).toFixed(2)} m`;
    row.innerHTML = `<span>${index + 1}. ${terrainLabels[element.kind] ?? "导入障碍"} · ${detail}</span>`;
    row.onclick = () => { terrainState.selected = index; repaintTerrainEditor(); };
    const remove = document.createElement("button");
    remove.textContent = "删除";
    remove.onclick = (event) => {
      event.stopPropagation();
      terrainState.elements.splice(index, 1);
      terrainState.selected = null;
      repaintTerrainEditor();
    };
    row.append(remove);
    return row;
  }));
}

function repaintTerrainEditor() {
  repaintTerrainMap();
  renderTerrainElements();
  updateTerrainElementEditor();
  renderTerrain();
}

function updateTerrainElementEditor() {
  const element = terrainState.elements[terrainState.selected];
  $("terrainElementEditor").hidden = !element;
  if (!element) return;
  $("elementEditorTitle").textContent = `${terrainLabels[element.kind]}参数`;
  document.querySelectorAll("[data-element-for]").forEach((label) => {
    label.hidden = !label.dataset.elementFor.split(" ").includes(element.kind);
  });
  $("elementX").value = element.x.toFixed(2);
  $("elementY").value = element.y.toFixed(2);
  $("elementYaw").value = THREE.MathUtils.radToDeg(element.yaw || 0).toFixed(0);
  const fields = {
    elementLength: element.length, elementWidth: element.width, elementHeight: element.height,
    stepDepth: element.stepDepth, stepWidth: element.stepWidth, stepHeight: element.stepHeight,
    stepCount: element.stepCount, elementSlope: element.slope,
    stoneColumns: element.columns, stoneRows: element.rows,
    stoneGapX: element.gapX, stoneGapY: element.gapY, stoneLayout: element.layout,
  };
  for (const [id, value] of Object.entries(fields)) {
    if (value !== undefined) $(id).value = typeof value === "number" ? Number(value.toFixed(2)) : value;
  }
}

function terrainElementAt(position) {
  for (let index = terrainState.elements.length - 1; index >= 0; index -= 1) {
    const element = terrainState.elements[index];
    const hit = elementBoxes(element).some((definition) => {
      const dx = position.x - definition.x, dy = position.y - definition.y, yaw = definition.yaw || 0;
      const localX = dx * Math.cos(yaw) + dy * Math.sin(yaw);
      const localY = -dx * Math.sin(yaw) + dy * Math.cos(yaw);
      return Math.abs(localX) <= definition.sx && Math.abs(localY) <= definition.sy;
    });
    if (hit || Math.hypot(element.x - position.x, element.y - position.y) < .25) return index;
  }
  return -1;
}

function moveTerrainElement(index, x, y) {
  const element = terrainState.elements[index];
  if (!element) return;
  element.x = THREE.MathUtils.clamp(x, -TERRAIN_AREA.x, TERRAIN_AREA.x);
  element.y = THREE.MathUtils.clamp(y, -TERRAIN_AREA.y, TERRAIN_AREA.y);
  terrainState.selected = index;
  repaintTerrainEditor();
  $("terrainHint").textContent = "障碍位置已更新预览；点击“应用到场景”同步物理碰撞。";
}

function addTerrainElement(position) {
  const nearby = terrainElementAt(position);
  if (nearby >= 0) terrainState.selected = nearby;
  else {
    terrainState.elements.push(newTerrainElement(terrainState.tool, position.x, position.y));
    terrainState.selected = terrainState.elements.length - 1;
  }
  repaintTerrainEditor();
}

function installTerrainMapDrag() {
  const canvas = $("terrainMap");
  let drag = null;
  let suppressClick = false;
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  canvas.addEventListener("pointerdown", (event) => {
    suppressClick = false;
    if (isBusy() || (event.button !== 0 && !(event.button === 2 && event.shiftKey))) return;
    const point = terrainCanvasPosition(event);
    const index = terrainElementAt(point);
    if (index < 0) return;
    const element = terrainState.elements[index];
    drag = { pointerId: event.pointerId, index, startX: event.clientX, startY: event.clientY,
      moved: false, offsetX: element.x - point.x, offsetY: element.y - point.y };
    terrainState.selected = index;
    repaintTerrainMap();
    renderTerrainElements();
    updateTerrainElementEditor();
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = "grabbing";
    event.preventDefault();
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drag) {
      canvas.style.cursor = terrainElementAt(terrainCanvasPosition(event)) >= 0 ? "grab" : "";
      return;
    }
    if (drag.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 3) return;
    drag.moved = true;
    const point = terrainCanvasPosition(event);
    moveTerrainElement(drag.index, point.x + drag.offsetX, point.y + drag.offsetY);
    canvas.style.cursor = "grabbing";
    event.preventDefault();
  });
  const release = (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    suppressClick = event.type === "pointerup" && drag.moved;
    drag = null;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    canvas.style.cursor = "";
    event.preventDefault();
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("click", (event) => {
    if (suppressClick) { suppressClick = false; return; }
    if (event.button === 0 && !isBusy()) addTerrainElement(terrainCanvasPosition(event));
  });
}

function importTerrainScene(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const content = String(reader.result);
      if (file.name.toLowerCase().endsWith(".xml")) {
        const document = new DOMParser().parseFromString(content, "text/xml");
        const imported = [...document.querySelectorAll('geom[type="box"]')].map((geom) => {
          const position = vector(geom.getAttribute("pos") ?? "", 3, [0, 0, 0]);
          const size = vector(geom.getAttribute("size") ?? "", 3, [.8, .8, .2]);
          const euler = vector(geom.getAttribute("euler") ?? "", 3, [0, 0, 0]);
          return normalizeTerrainElement({ kind: size[0] > 1.1 && size[1] < .3 ? "wall" : "platform",
            x: position[0], y: position[1], yaw: euler[2] || 0,
            length: size[0] * 2, width: size[1] * 2, height: size[2] * 2 });
        });
        if (!imported.length) throw new Error("未找到可导入的 box 地形；高度场和外部 mesh 需先导出为 ArenaX JSON。");
        terrainState.elements = imported;
      } else {
        const scene = JSON.parse(content);
        const terrain = scene.terrain ?? scene;
        if (terrain.kind && ["flat", "slope", "stairs", "obstacle_mix"].includes(terrain.kind)) terrainState.kind = terrain.kind;
        terrainState.seed = Number(terrain.seed ?? terrainState.seed);
        terrainState.height = Number(terrain.height ?? terrain.obstacle_height ?? terrainState.height);
        terrainState.elements = (scene.elements ?? []).map((element) => normalizeTerrainElement({
          ...element, height: element.height ?? element.size?.[2] ?? terrainState.height,
        }));
      }
      terrainState.selected = null;
      $("terrainKind").value = terrainState.kind;
      $("terrainSeed").value = terrainState.seed;
      repaintTerrainEditor();
      setNotice("地形已导入预览；点击“应用到场景”后写入浏览器内 MuJoCo 物理模型。");
    } catch (error) { setNotice(error.message || String(error), true); }
  };
  reader.readAsText(file);
}

function exportTerrainScene() {
  const payload = { version: 2, name: "src-simulator-terrain", terrain: { kind: terrainState.kind, seed: terrainState.seed, height: terrainState.height }, elements: terrainState.elements };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "src-simulator-terrain.json";
  anchor.click();
  URL.revokeObjectURL(url);
}


  function install() {
  $("terrainKind").onchange = (event) => { terrainState.kind = event.target.value; repaintTerrainEditor(); };
  $("terrainSeed").oninput = (event) => { terrainState.seed = Number(event.target.value) || 0; repaintTerrainEditor(); };
  function editSelectedTerrain(key, value, input) {
    const element = terrainState.elements[terrainState.selected];
    if (!element || input.value.trim() === "" || !Number.isFinite(value) || !input.checkValidity()) {
      updateTerrainElementEditor();
      return;
    }
    if (key === "x") value = THREE.MathUtils.clamp(value, -TERRAIN_AREA.x, TERRAIN_AREA.x);
    if (key === "y") value = THREE.MathUtils.clamp(value, -TERRAIN_AREA.y, TERRAIN_AREA.y);
    element[key] = value;
    if (element.kind === "ramp") {
      if (key === "slope" || key === "length") element.height = element.length * element.slope / 100;
      else if (key === "height") element.slope = element.height / element.length * 100;
    }
    repaintTerrainEditor();
  }
  const elementFields = {
    elementX: "x", elementY: "y", elementLength: "length", elementWidth: "width", elementHeight: "height",
    stepDepth: "stepDepth", stepWidth: "stepWidth", stepHeight: "stepHeight", stepCount: "stepCount",
    elementSlope: "slope", stoneColumns: "columns", stoneRows: "rows", stoneGapX: "gapX", stoneGapY: "gapY",
  };
  for (const [id, key] of Object.entries(elementFields)) {
    $(id).onchange = (event) => editSelectedTerrain(key, Number(event.target.value), event.target);
  }
  $("elementYaw").onchange = (event) => editSelectedTerrain("yaw", THREE.MathUtils.degToRad(Number(event.target.value)), event.target);
  $("stoneLayout").onchange = (event) => {
    const element = terrainState.elements[terrainState.selected];
    if (!element || element.kind !== "stones") return;
    element.layout = event.target.value;
    repaintTerrainEditor();
  };
  document.querySelectorAll("[data-terrain-tool]").forEach((button) => {
    button.onclick = () => {
      terrainState.tool = button.dataset.terrainTool;
      document.querySelectorAll("[data-terrain-tool]").forEach((item) => item.classList.toggle("active", item === button));
      $("terrainHint").textContent = `当前工具：${terrainLabels[terrainState.tool]}。点击空白处放置，直接拖动已有标记调整位置。`;
    };
  });
  installTerrainMapDrag();
  $("terrainClear").onclick = () => { terrainState.elements = []; terrainState.selected = null; repaintTerrainEditor(); };
  $("terrainApply").onclick = () => {
    applyTerrain().catch((error) => {
      setStatus("地形同步失败", "error");
      $("terrainHint").textContent = error.message || String(error);
      setNotice(error.message || String(error), true);
    });
  };
  $("terrainExport").onclick = exportTerrainScene;
  $("terrainImport").onchange = (event) => {
    const [file] = event.target.files;
    if (file) importTerrainScene(file);
    event.target.value = "";
  };
  }

  return { install, repaintTerrainEditor, exportTerrainScene };
}
