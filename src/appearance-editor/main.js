// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    Origo 外观调色台：实时预览、按语义组/零件调色、分区色块、导出 JSON 与 3MF 命令。
 *    与仿真器共用同一份渲染与着色实现（robot-assets.js），所见即所得。
 */

import * as THREE from "three";

import { APPEARANCE_SKINS, DEFAULT_APPEARANCE, applyAppearance, buildRobot, robotPackage } from "../simulator/robot-assets.js";
import { createScene } from "../simulator/scene.js";

const GROUP_KEYS = ["body", "torso", "pelvis", "head", "thigh", "knee", "ankle", "foot", "upperArm", "forearm", "legs", "arms", "details"];
const GROUP_LABELS = {
  body: "机身", torso: "躯干", pelvis: "骨盆", head: "头部",
  thigh: "大腿", knee: "膝", ankle: "踝", foot: "脚掌",
  upperArm: "上臂", forearm: "小臂", legs: "腿(总)", arms: "臂(总)", details: "小件",
};
const AXES = ["x", "y", "z"];
const AXIS_LABELS = { x: "前后", y: "左右", z: "上下" };

const $ = (id) => document.getElementById(id);
const clone = (value) => JSON.parse(JSON.stringify(value));

const view = createScene($("view"));
const mount = $("view");
function resize() {
  const width = mount.clientWidth || 1;
  const height = mount.clientHeight || 1;
  view.renderer.setSize(width, height, false);
  view.camera.aspect = width / height;
  view.camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(mount);
resize();

let robot = null;
let links = [];
let draft = clone(APPEARANCE_SKINS.find((skin) => skin.id === DEFAULT_APPEARANCE) || APPEARANCE_SKINS[0]);
let selectedLink = null;

// 调色台没有物理步进：按 MJCF 树重建父子关系并赋静态位姿（pos/euler）。
// buildRobot 把每个 body 节点都挂在根组上，靠仿真器每帧用世界坐标覆盖；
// 这里没有物理，必须自己把节点挂回父 body，否则零件会按"父节点在原点"散开。
function applyStaticPose(asset, nodes) {
  let placed = 0;
  for (const body of asset.document.querySelectorAll("body")) {
    const name = body.getAttribute("name");
    const node = name ? nodes.get(name) : null;
    if (!node) continue;
    const pos = body.getAttribute("pos");
    if (pos) node.position.fromArray(pos.trim().split(/\s+/).map(Number));
    const euler = body.getAttribute("euler");
    if (euler) {
      const [rx, ry, rz] = euler.trim().split(/\s+/).map(Number);
      node.rotation.set(rx * Math.PI / 180, ry * Math.PI / 180, rz * Math.PI / 180);
    }
    const quat = body.getAttribute("quat");
    if (quat) {
      const [w, x, y, z] = quat.trim().split(/\s+/).map(Number);
      node.quaternion.set(x, y, z, w);
    }
    // 找最近的祖先 body，把节点挂到它下面（root 保持不动）。
    let parent = body.parentElement;
    while (parent && parent.tagName.toLowerCase() !== "body") parent = parent.parentElement;
    const parentNode = parent ? nodes.get(parent.getAttribute("name")) : null;
    if (parentNode && node.parent !== parentNode) parentNode.add(node);
    placed += 1;
  }
  return placed;
}

function applyDraft() {
  if (robot) applyAppearance(robot, draft);
}

// 把相机收到机器人身上：调色时零件要占据画面主体。
function frameRobot() {
  const box = new THREE.Box3().setFromObject(robot);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const radius = Math.max(size.x, size.y, size.z) || 1;
  view.orbit.target.copy(center);
  view.camera.position.copy(center).addScaledVector(new THREE.Vector3(0.5, -0.95, 0.35).normalize(), radius * 1.9);
  view.camera.updateProjectionMatrix();
  view.orbit.update();
}

function animate() {
  requestAnimationFrame(animate);
  view.orbit?.update?.();
  view.renderer.render(view.scene, view.camera);
}

// ---------- 语义组 ----------
function renderGroups() {
  const wrap = $("groupRows");
  wrap.textContent = "";
  // 只显示这套皮肤实际定义的组；细分组（大腿/膝/上臂…）由模板决定。
  const present = GROUP_KEYS.filter((key) => draft.groups?.[key]);
  for (const key of present) {
    const entry = draft.groups[key];
    const row = document.createElement("div");
    row.className = "group-row";
    row.innerHTML = `<span class="name">${GROUP_LABELS[key]}</span>`;
    const input = document.createElement("input");
    input.type = "color";
    input.value = entry.color;
    input.oninput = () => {
      draft.groups = draft.groups || {};
      draft.groups[key] = { ...(draft.groups[key] || {}), color: input.value };
      const code = row.querySelector("code");
      if (code) code.textContent = input.value;
      applyDraft();
    };
    const code = document.createElement("code");
    code.textContent = entry.color;
    row.append(input, code);
    wrap.append(row);
  }
  // 皮肤里没有的组：给一个补齐入口，方便从粗分组（body/legs/arms）过渡到细分组。
  const missing = GROUP_KEYS.filter((key) => !draft.groups?.[key]);
  if (!missing.length) return;
  const addRow = document.createElement("div");
  addRow.className = "group-add";
  const select = document.createElement("select");
  for (const key of missing) {
    const option = document.createElement("option");
    option.value = key;
    option.textContent = GROUP_LABELS[key] || key;
    select.append(option);
  }
  const button = document.createElement("button");
  button.textContent = "+ 添加语义组";
  button.onclick = () => {
    draft.groups = draft.groups || {};
    draft.groups[select.value] = { color: draft.groups.body?.color || "#cccccc" };
    applyDraft();
    renderGroups();
  };
  addRow.append(select, button);
  wrap.append(addRow);
}

// ---------- 零件 ----------
function renderLinks() {
  const select = $("linkSelect");
  select.textContent = "";
  for (const link of links) {
    const option = document.createElement("option");
    option.value = link;
    option.textContent = link;
    select.append(option);
  }
  select.value = selectedLink && links.includes(selectedLink) ? selectedLink : links[0] || "";
  selectedLink = select.value;
  select.onchange = () => { selectedLink = select.value; renderPart(); };
}

function ensurePart(link) {
  draft.parts = draft.parts || {};
  return draft.parts[link];
}

function renderPart() {
  const wrap = $("partEditor");
  wrap.textContent = "";
  if (!selectedLink) { wrap.innerHTML = `<p class="empty">没有可编辑的连杆。</p>`; return; }
  const groupKey = /thigh|knee|ankle|foot/.test(selectedLink) ? "legs"
    : /arm|elbow|shoulder|wrist|hand/.test(selectedLink) ? "arms"
      : /head|neck/.test(selectedLink) ? "head" : "body";
  const part = draft.parts?.[selectedLink];
  const accent = draft.accents?.[selectedLink];
  const effective = accent || part?.color || draft.groups?.[groupKey]?.color || "#cccccc";

  const colorField = document.createElement("label");
  colorField.className = "field";
  colorField.innerHTML = `<span>底色（当前生效 ${effective}，组 ${GROUP_LABELS[groupKey]}）</span>`;
  const colorInput = document.createElement("input");
  colorInput.type = "color";
  colorInput.value = effective;
  colorInput.oninput = () => {
    ensurePart(selectedLink);
    draft.parts[selectedLink] = { ...(draft.parts[selectedLink] || {}), color: colorInput.value };
    delete draft.accents?.[selectedLink];
    applyDraft();
    renderPart();
  };
  colorField.append(colorInput);
  wrap.append(colorField);

  const clear = document.createElement("button");
  clear.textContent = "清除该零件的覆盖";
  clear.onclick = () => {
    if (draft.parts) delete draft.parts[selectedLink];
    if (draft.accents) delete draft.accents[selectedLink];
    applyDraft();
    renderPart();
  };
  wrap.append(clear);

  const blocks = draft.parts?.[selectedLink]?.blocks || [];
  const list = document.createElement("div");
  list.className = "blocks";
  blocks.forEach((block, index) => {
    const row = document.createElement("div");
    row.className = "block-row";
    const axis = document.createElement("select");
    for (const key of AXES) {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = AXIS_LABELS[key];
      axis.append(option);
    }
    axis.value = block.axis;
    axis.onchange = () => { block.axis = axis.value; applyDraft(); };

    const from = document.createElement("input");
    from.type = "range"; from.min = "0"; from.max = "100"; from.step = "1";
    from.value = String(Math.round(block.from * 100));
    const to = document.createElement("input");
    to.type = "range"; to.min = "0"; to.max = "100"; to.step = "1";
    to.value = String(Math.round(block.to * 100));
    const label = document.createElement("output");
    label.textContent = `${block.from.toFixed(2)}–${block.to.toFixed(2)}`;
    from.oninput = () => {
      block.from = Math.min(Number(from.value) / 100, block.to - 0.01);
      label.textContent = `${block.from.toFixed(2)}–${block.to.toFixed(2)}`;
      applyDraft();
    };
    to.oninput = () => {
      block.to = Math.max(Number(to.value) / 100, block.from + 0.01);
      label.textContent = `${block.from.toFixed(2)}–${block.to.toFixed(2)}`;
      applyDraft();
    };

    const color = document.createElement("input");
    color.type = "color";
    color.value = block.color;
    color.oninput = () => { block.color = color.value; applyDraft(); };

    const remove = document.createElement("button");
    remove.className = "del";
    remove.textContent = "×";
    remove.title = "删除色块";
    remove.onclick = () => {
      draft.parts[selectedLink].blocks.splice(index, 1);
      applyDraft();
      renderPart();
    };

    row.append(axis, from, to, color, remove);
    list.append(row);
    list.append(label);
  });
  wrap.append(list);

  const add = document.createElement("button");
  add.textContent = "+ 添加色块";
  add.onclick = () => {
    ensurePart(selectedLink);
    const existing = draft.parts[selectedLink] || { color: effective };
    existing.blocks = existing.blocks || [];
    existing.blocks.push({ axis: "z", from: 0.4, to: 0.6, color: "#ffffff" });
    draft.parts[selectedLink] = existing;
    applyDraft();
    renderPart();
  };
  wrap.append(add);

  // ---------- 体积区域 ----------
  const regions = draft.parts?.[selectedLink]?.regions || [];
  const regionList = document.createElement("div");
  regionList.className = "regions";
  regions.forEach((region, index) => {
    const row = document.createElement("div");
    row.className = "region-row";
    const kind = document.createElement("select");
    for (const [value, label] of [["box", "盒"], ["sphere", "球"], ["cylinder", "柱"]]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      kind.append(option);
    }
    kind.value = region.type || "box";
    kind.onchange = () => { region.type = kind.value; applyDraft(); };

    const center = region.center || [0, 0, 0];
    const axisInput = (indexInCenter, label) => {
      const input = document.createElement("input");
      input.type = "range"; input.min = "-50"; input.max = "50"; input.step = "1";
      input.value = String(Math.round((center[indexInCenter] ?? 0) * 100));
      input.title = label;
      input.oninput = () => {
        region.center = [0, 1, 2].map((slot) => (slot === indexInCenter
          ? Number(input.value) / 100
          : Number((region.center || [0, 0, 0])[slot] ?? 0)));
        applyDraft();
      };
      return input;
    };
    const cx = axisInput(0, "中心 x（前后）");
    const cy = axisInput(1, "中心 y（左右）");
    const cz = axisInput(2, "中心 z（上下）");

    const radial = (region.type || "box") !== "box";
    const scale = document.createElement("input");
    scale.type = "range"; scale.min = "5"; scale.max = "100"; scale.step = "1";
    scale.value = String(Math.round((radial ? (region.radius ?? 0.28) : (region.size?.[0] ?? 0.6)) * 100));
    scale.title = radial ? "半径" : "尺寸";
    scale.oninput = () => {
      if (radial) region.radius = Number(scale.value) / 100;
      else region.size = [Number(scale.value) / 100, Number(scale.value) / 100, Number(scale.value) / 100];
      applyDraft();
    };

    const color = document.createElement("input");
    color.type = "color";
    color.value = region.color;
    color.oninput = () => { region.color = color.value; applyDraft(); };

    const remove = document.createElement("button");
    remove.className = "del";
    remove.textContent = "×";
    remove.title = "删除区域";
    remove.onclick = () => {
      draft.parts[selectedLink].regions.splice(index, 1);
      applyDraft();
      renderPart();
    };

    row.append(kind, cx, cy, cz, scale, color, remove);
    regionList.append(row);
  });
  wrap.append(regionList);

  const addRegion = document.createElement("button");
  addRegion.textContent = "+ 添加体积区域";
  addRegion.onclick = () => {
    ensurePart(selectedLink);
    const existing = draft.parts[selectedLink] || { color: effective };
    existing.regions = existing.regions || [];
    existing.regions.push({ type: "sphere", color: "#ffffff", center: [0, 0, 0.2], radius: 0.3 });
    draft.parts[selectedLink] = existing;
    applyDraft();
    renderPart();
  };
  wrap.append(addRegion);

  // ---------- 贴片图形 ----------
  const decals = draft.parts?.[selectedLink]?.decals || [];
  const decalList = document.createElement("div");
  decalList.className = "blocks";
  decals.forEach((decal, index) => {
    const row = document.createElement("div");
    row.className = "decal-row";
    const shape = document.createElement("select");
    for (const [value, label] of [["circle", "圆"], ["ring", "环"], ["square", "方"], ["bar", "条"]]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      shape.append(option);
    }
    shape.value = decal.shape;
    shape.onchange = () => { decal.shape = shape.value; applyDraft(); renderPart(); };

    const axis = document.createElement("select");
    for (const key of AXES) {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = AXIS_LABELS[key];
      axis.append(option);
    }
    axis.value = decal.axis;
    axis.onchange = () => { decal.axis = axis.value; applyDraft(); };

    const u = document.createElement("input");
    u.type = "range"; u.min = "-50"; u.max = "50"; u.step = "1";
    u.value = String(Math.round((decal.u ?? 0) * 100));
    u.title = "面内横向";
    u.oninput = () => { decal.u = Number(u.value) / 100; applyDraft(); };

    const v = document.createElement("input");
    v.type = "range"; v.min = "-50"; v.max = "50"; v.step = "1";
    v.value = String(Math.round((decal.v ?? 0) * 100));
    v.title = "面内纵向";
    v.oninput = () => { decal.v = Number(v.value) / 100; applyDraft(); };

    const size = document.createElement("input");
    size.type = "range"; size.min = "5"; size.max = "80"; size.step = "1";
    size.value = String(Math.round((decal.size ?? 0.2) * 100));
    size.title = "尺寸";
    size.oninput = () => { decal.size = Number(size.value) / 100; applyDraft(); };

    const color = document.createElement("input");
    color.type = "color";
    color.value = decal.color;
    color.oninput = () => { decal.color = color.value; applyDraft(); };

    const remove = document.createElement("button");
    remove.className = "del";
    remove.textContent = "×";
    remove.title = "删除贴片";
    remove.onclick = () => {
      draft.parts[selectedLink].decals.splice(index, 1);
      applyDraft();
      renderPart();
    };

    row.append(shape, axis, u, v, size, color, remove);
    decalList.append(row);
  });
  wrap.append(decalList);

  const addDecal = document.createElement("button");
  addDecal.textContent = "+ 添加贴片";
  addDecal.onclick = () => {
    ensurePart(selectedLink);
    const existing = draft.parts[selectedLink] || { color: effective };
    existing.decals = existing.decals || [];
    existing.decals.push({ shape: "circle", axis: "x", side: "+", u: 0, v: 0, size: 0.2, thickness: 0.005, color: "#ffffff" });
    draft.parts[selectedLink] = existing;
    applyDraft();
    renderPart();
  };
  wrap.append(addDecal);
}

// ---------- 皮肤选择与导出 ----------
function loadSkin(id) {
  const skin = APPEARANCE_SKINS.find((entry) => entry.id === id);
  if (!skin) return;
  draft = clone(skin);
  renderGroups();
  renderPart();
  applyDraft();
}

function buildOutput() {
  return {
    schema: "roborigo-appearance/2",
    id: draft.id || "custom",
    title: draft.title || "自定义外观",
    version: "1.0.0",
    robot: draft.robot || "origo",
    groups: draft.groups,
    parts: draft.parts || {},
    accents: draft.accents || {},
  };
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

async function copy(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    $("hint").textContent = message;
  } catch {
    $("output").hidden = false;
    $("output").value = text;
    $("output").select();
    $("hint").textContent = "剪贴板不可用，已把内容放到下面的文本框。";
  }
}

$("skinSelect").onchange = (event) => loadSkin(event.target.value);
$("exportJson").onclick = () => {
  const skin = buildOutput();
  download(`${skin.id}.json`, `${JSON.stringify(skin, null, 2)}\n`);
  $("hint").textContent = `已下载 ${skin.id}.json`;
};
$("copyJson").onclick = () => copy(`${JSON.stringify(buildOutput(), null, 2)}\n`, "已复制外观 JSON。");
$("copyCmd").onclick = () => {
  const id = buildOutput().id;
  copy(
    `python tools/export_3mf.py --config templates/${id}.json --urdf ../origo-description/assets/origo/urdf/origo.urdf --parts "../origo-description/assets/origo/meshes/*.STL" --out build/${id}.3mf`,
    "已复制 3MF 导出命令（在 roborigo-appearance 目录下执行）。",
  );
};

// ---------- 启动 ----------
const select = $("skinSelect");
for (const skin of APPEARANCE_SKINS) {
  const option = document.createElement("option");
  option.value = skin.id;
  option.textContent = skin.title;
  select.append(option);
}
select.value = draft.id;

renderGroups();
$("partEditor").innerHTML = `<p class="empty">正在加载机器人…</p>`;

try {
  const asset = await robotPackage("origo", (progress) => {
    $("hint").textContent = `加载机器人 ${Math.round(progress * 100)}%`;
  });
  const visual = buildRobot(asset);
  robot = visual.group;
  links = [...visual.nodes.keys()].sort();
  applyStaticPose(asset, visual.nodes);
  view.scene.add(robot);
  frameRobot();
  // 调试句柄：验证贴片位置/朝向，也方便自动化截图。
  window.__editor = { THREE, view, get robot() { return robot; }, get draft() { return draft; }, applyDraft };
  renderLinks();
  renderPart();
  applyDraft();
  $("hint").textContent = "拖动旋转、滚轮缩放。改完下载 JSON，放到 roborigo-appearance/templates/ 后跑 sync_web.py。";
  animate();
} catch (error) {
  $("hint").textContent = `机器人加载失败：${error.message}`;
  $("partEditor").innerHTML = `<p class="empty">${error.message}</p>`;
}
