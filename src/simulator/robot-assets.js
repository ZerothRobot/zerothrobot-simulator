// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    加载机器人 MJCF 与网格，构建 Three.js 节点树并释放几何与材质。
 *
 * 网格来源：
 *    渲染网格来自单个索引化网格包 `meshes.bin`（由 scripts/pack-meshes.mjs 生成）；
 *    物理只用那些仍被碰撞 geom 引用的网格，优先取 physics/ 下的低面数副本
 *    （scripts/pack-physics-meshes.mjs 生成），通过 MjVFS 交给 MuJoCo。
 *    两者分离后，渲染不再需要下载逐件 STL，MJCF 也不再为纯视觉网格读取文件。
 */

import * as THREE from "three";

import { fetchBinary } from "../shared/binary.js";
import { cachedFetch } from "../shared/asset-cache.js";
import { declareAsset, loadAssetSizes } from "../shared/asset-sizes.js";
import { applyTransform, assetUrl, attribute, vector } from "../shared/mjcf.js";
import { parseMeshPack } from "./mesh-pack.js";
import { geometryFromCreased, withCreasedNormals } from "./mesh-normals.js";
import { stripVisualMeshes } from "./physics-xml.js";
import { robots } from "./config.js";
import appearanceManifest from "./appearances.json";
import { PartPaint, shaderUniforms } from "./appearance-paint.js";
import { PBR_ROLES, applyRobotLighting, pbrFor, ruleMaterial } from "./appearance-rules.js";
import { getLang, tr } from "./i18n.js";

const robotCache = new Map();

// 外观来自 roborigo-appearance：多色三段渐变 + 按连杆指定整件颜色。
// appearances.json 由 roborigo-appearance/tools/sync_web.py 生成并入库，
// 构建时不依赖兄弟仓库。
export const APPEARANCE_SKINS = appearanceManifest.skins;
export const DEFAULT_APPEARANCE = appearanceManifest.default;
// 配色规则在着色器里逐片元求值（appearance-rules.js），这里只按连杆把规则装进材质。
const SKIN_BY_ID = new Map(APPEARANCE_SKINS.map((skin) => [skin.id, skin]));
export function appearanceSkin(key) {
  // 允许直接传入外观对象：调色台预览与「导入外观」都走这条路径。
  if (key && typeof key === "object") return key;
  return SKIN_BY_ID.get(key) || SKIN_BY_ID.get(DEFAULT_APPEARANCE) || APPEARANCE_SKINS[0];
}

// 中性灰阶按亮度映射到配色 ramps；带饱和度的语义件（标记/传感器）保持原色。
function shellKey(base) {
  const max = Math.max(...base), min = Math.min(...base);
  if (max - min > 0.12) return null;
  const light = (max + min) / 2;
  return light > 0.8 ? "white" : light > 0.5 ? "metal" : light > 0.25 ? "gray" : "black";
}

// 一条网格所属的连杆名：向上找最近的具名节点（buildRobot 里按 MJCF body 名建组）。
function linkNameOf(node) {
  let cursor = node;
  while (cursor) {
    if (cursor.name) return cursor.name;
    cursor = cursor.parent;
  }
  return null;
}

// 细分语义组：越靠前越具体，找不到就退到大类，最后退到 body。
// 这样皮肤既能只写 body/legs/arms，也能细到"大腿/小腿/脚掌、上臂/小臂"。
// details 是"细节件"（IMU、传感器、指示灯一类）：皮肤里给了 details 颜色才生效，否则退到 body。
const GROUP_CHAINS = [
  [/^imu|sensor|marker|led|light|camera|lidar|detail|logo|badge/, ["details", "body"]],
  [/foot|toe|sole/, ["foot", "ankle", "legs", "body"]],
  [/ankle/, ["ankle", "foot", "legs", "body"]],
  [/knee/, ["knee", "legs", "body"]],
  [/thigh/, ["thigh", "legs", "body"]],
  [/elbow/, ["forearm", "arms", "body"]],
  [/arm|shoulder|wrist|hand/, ["upperArm", "arms", "body"]],
  [/head|neck/, ["head", "body"]],
  [/torso|chest/, ["torso", "body"]],
  [/pelvis|hip|waist/, ["pelvis", "body"]],
];

// 表面工艺：叠在零件 PBR 档位（appearance-rules.js 的 PBR_ROLES）之上的一层皮肤级修正。
// 只换颜色的话 6 套皮肤都是同一种塑料质感；工艺把"哑光壳/亮面漆/金属漆"区分开。
//   roughness：乘在零件档位上（零件档位决定基础粗糙度）。
//   metalness：**工艺自己的金属度目标值**，不再乘零件档位——
//     金属度是"漆面 vs 金属"的物理分界，哑光/亮面漆是电介质（≈0），只有金属漆才接近金属。
//     早先按"零件档位 × 工艺系数"算，origo 全部零件都是同一个中性灰（归类为 metal），
//     于是瓷白/蓝白这类白漆皮肤被渲染成镀铬，银光闪闪、完全不像白漆。
//   env：环境反射强度（需显式给材质挂环境贴图才生效，见 applyAppearance）。
export const FINISHES = {
  matte: { roughness: 1.35, metalness: 0, env: 0 },
  satin: { roughness: 1, metalness: .3, env: 1.15 },
  gloss: { roughness: .6, metalness: .1, env: 1.3 },
  metallic: { roughness: .72, metalness: .74, env: 1.6 },
};
export const FINISH_LABELS = { matte: tr("哑光"), satin: tr("缎面"), gloss: tr("亮面"), metallic: tr("金属漆") };

function groupChain(link) {
  const name = String(link || "").toLowerCase();
  for (const [pattern, chain] of GROUP_CHAINS) if (pattern.test(name)) return chain;
  return ["body"];
}

function groupOfLink(link) {
  return groupChain(link)[0];
}

// 按优先级在皮肤里找第一个有定义的组。
function groupEntry(skin, link) {
  for (const key of groupChain(link)) {
    const entry = skin.groups?.[key];
    if (entry?.color) return entry;
  }
  return skin.groups?.body;
}

// 按连杆解析配色：parts[link] 优先，否则取语义组；accents 是整件覆盖的简写。
// 必须把 blocks / regions / decals 一起透传——漏掉任何一项都表现为"某个功能完全不生效"。
function resolvePart(skin, link) {
  const accent = skin.accents?.[link] || Object.entries(skin.accents || {})
    .find(([key]) => key.toLowerCase() === String(link).toLowerCase())?.[1];
  if (accent) return { color: accent, blocks: [], regions: [], decals: [] };
  const part = skin.parts?.[link] || Object.entries(skin.parts || {})
    .find(([key]) => key.toLowerCase() === String(link).toLowerCase())?.[1];
  if (part) {
    const group = groupEntry(skin, link);
    return { color: part.color || group?.color, blocks: part.blocks || [], regions: part.regions || [], decals: part.decals || [], textures: part.textures || [], finish: part.finish || null };
  }
  const group = groupEntry(skin, link);
  return { color: group?.color, blocks: group?.blocks || [], regions: group?.regions || [], decals: group?.decals || [], textures: group?.textures || [] };
}

function setFlat(mesh, color) {
  if (mesh.material?.userData?.ruleKey) {
    // 从"有规则"切回"纯色"：必须换回普通材质，否则着色器还在按规则求值。
    const previous = mesh.material;
    const pbr = pbrFor(mesh.userData.pbr);
    mesh.material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(color), roughness: pbr.roughness, metalness: pbr.metalness,
    });
    previous.dispose();
    return;
  }
  mesh.material.color.set(color);
}

// 硬边界图案/色块：规则的解析形式在 appearance-paint.js，颜色的求值在着色器里
// （appearance-rules.js）。不再往几何上烘顶点色——颜色边界是解析曲线，
// 换皮肤也不重建几何。导出端用同一条边界去切几何，参数同源。
function applyRules(mesh, part) {
  const geometry = mesh.geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const paint = new PartPaint(part, [box.min.x, box.min.y, box.min.z], [box.max.x, box.max.y, box.max.z]);
  const next = ruleMaterial(shaderUniforms(paint), mesh.material?.userData?.ruleKey ? mesh.material : null, mesh.userData.pbr);
  if (mesh.material !== next) mesh.material = next;
}

/**
 * 把一套皮肤落到机器人节点树上。
 * @param {THREE.Object3D} group 机器人根节点（buildRobot 的 group 或包着它的容器）
 * @param {string|object} key 皮肤 id 或皮肤对象
 * @param {{environment?: THREE.Texture|null}} [options] environment：当前档位可用的环境贴图。
 *   传了才让"工艺 env 系数"真正生效（见下方注释）；不传/null = 轻量档，材质退回 scene.environment 口径。
 */
export function applyAppearance(group, key, options = {}) {
  const skin = appearanceSkin(key);
  const finish = FINISHES[skin.finish] || FINISHES.satin;
  const matte = skin.finish === "matte";
  const glow = Number(skin.glow) || 0;
  const environment = options.environment ?? null;
  const listedLinks = new Set([
    ...Object.keys(skin.parts || {}),
    ...Object.keys(skin.accents || {}),
  ].map((name) => name.toLowerCase()));
  group.traverse((node) => {
    if (!node.isMesh) return;
    const role = node.userData.paint || (node.userData.paintBase ? shellKey(node.userData.paintBase) : null);
    const link = linkNameOf(node);
    // 语义件（传感器/标记/纯色件）默认保持原色；但皮肤里点名指定的零件必须能改色，
    // 否则"某些件改不动"——那类件往往正是饱和度较高的关节盖、脚垫。
    const explicit = Boolean(link) && listedLinks.has(String(link).toLowerCase());
    if (!role && !explicit) return;
    const part = resolvePart(skin, link);
    if (!part.color) return;
    if (part.blocks.length || part.regions?.length || part.decals?.length || part.textures?.length) applyRules(node, part);
    else setFlat(node, part.color);
  });
  // 工艺与自发光在着色之后统一叠加：换皮肤只改这几个标量，不重建材质。
  group.traverse((node) => {
    if (!node.isMesh) return;
    const role = pbrFor(node.userData.pbr);
    const material = node.material;
    if (!material.userData.ruleKey) material.onBeforeCompile = applyRobotLighting;
    // 金属度以工艺为准，零件档位只做相对修正（金属件记 1，白/灰/黑件按比例收一点）。
    const roleMetal = Math.min(1, Math.max(.25, role.metalness / PBR_ROLES.metal.metalness));
    // 没有环境贴图（轻量档）时金属没有反射来源，直接给高金属度会把机身渲染成一坨黑——
    // 所以把金属度压回漆面区间、粗糙度抬一点，只靠主光/半球光也能看出体积。
    // 哑光外观在高低画质下保持一致：完全粗糙、非金属，并关闭环境反射。
    // 直射光仍保留明暗层次，但不再形成可见的镜面高光。
    const roughness = matte ? 1 : environment
      ? role.roughness * finish.roughness
      : Math.min(.62, Math.max(.3, role.roughness * finish.roughness + .12));
    const metalness = matte ? 0 : environment
      ? finish.metalness * roleMetal
      : Math.min(.3, finish.metalness * roleMetal * .35);
    material.roughness = Math.min(1, Math.max(.08, roughness));
    material.metalness = Math.min(.9, Math.max(0, metalness));
    // three r163：材质没有显式 envMap 时，envMapIntensity 会被 scene.environmentIntensity 覆盖，
    // 皮肤里的 env 系数就成了死代码（金属反射被压到 0.5，金属漆看着像哑光塑料）。
    // 显式挂上同一张 PMREM 贴图，工艺的反射强度才真正生效；贴图与 scene.environment 同源，
    // 不新增纹理、不新增采样次数。切档时由调用方重新调一次本函数换贴图。
    const environmentChanged = material.envMap !== environment;
    material.envMap = environment;
    material.envMapIntensity = finish.env;
    if (environmentChanged) material.needsUpdate = true;
    // 细节件（IMU/传感器/指示灯）按皮肤给的强度自发光：深色机身上它就是一颗状态灯。
    const link = linkNameOf(node);
    const isDetail = Boolean(link) && groupChain(link)[0] === "details" && Boolean(skin.groups?.details?.color);
    if (isDetail && glow > 0) {
      material.emissive.copy(material.color);
      material.emissiveIntensity = glow;
    } else if (material.emissiveIntensity) {
      material.emissive.setRGB(0, 0, 0);
      material.emissiveIntensity = 0;
    }
  });
}
async function fetchXml(path) {
  // 走资产缓存：index.html 的启动预取已经把场景 XML 拉进 CacheStorage，
  // 这里命中同一份响应，不会重复下载。
  const response = await cachedFetch(assetUrl(path));
  if (!response.ok) throw new Error(tr("资源加载失败 ({0}): {1}", response.status, path));
  if (response.headers.get("content-type")?.includes("text/html")) {
    throw new Error(tr("资源 {0} 返回了网页而非文件，请刷新页面或重启仿真服务", path));
  }
  return response.text();
}

// 可选资源：拿不到（404 等）就返回 null，让调用方回退到别的来源。
async function fetchOptional(path, onProgress) {
  try {
    return await fetchBinary(path, onProgress);
  } catch {
    return null;
  }
}

/**
 * 把整包渲染网格的折痕法线交给 worker 预先算好。
 * 返回 { task, baked }：task 在全部网格算完（或失败）后落定，baked 是 网格名 → 结果 的 Map。
 * 任何不可用（老浏览器、worker 脚本加载失败、单件出错）都只让对应件缺失，
 * buildRobot 会为缺的那件回退主线程同步计算——结果与 worker 算的逐字节相同。
 */
function startCreasedNormals(render) {
  const baked = new Map();
  if (typeof Worker === "undefined") return { task: Promise.resolve(baked), baked };
  let worker;
  try {
    worker = new Worker(new URL("./mesh-normals.worker.js", import.meta.url), { type: "module" });
    // worker 的 location 看不到页面 URL 的 ?lang=：先发一条语言消息，报错文案才跟界面同语言。
    worker.postMessage({ type: "lang", lang: getLang() });
  } catch {
    return { task: Promise.resolve(baked), baked };
  }
  const waiters = new Map();
  const finish = (id, value) => {
    const waiter = waiters.get(id);
    if (!waiter) return;
    waiters.delete(id);
    if (value) baked.set(waiter.name, value);
    waiter.resolve();
  };
  worker.onmessage = (event) => {
    const { id, error, positions, normals, index, vertexCount } = event.data || {};
    finish(id, error ? null : { positions, normals, index, vertexCount });
  };
  // worker 整体挂掉（脚本 404、跨源限制等）：全部回退主线程。
  worker.onerror = () => { for (const id of [...waiters.keys()]) finish(id, null); };
  const tasks = [];
  let id = 0;
  for (const [name, { positions, indices }] of render) {
    const jobId = id++;
    tasks.push(new Promise((resolve) => {
      waiters.set(jobId, { name, resolve });
      // 传副本（transfer 走会清空主线程那份）：主线程留着原件，worker 失败时回退用。
      const copyPositions = positions.slice();
      const copyIndices = indices.slice();
      worker.postMessage(
        { id: jobId, positions: copyPositions, indices: copyIndices },
        [copyPositions.buffer, copyIndices.buffer],
      );
    }));
  }
  const task = Promise.all(tasks).then(() => {
    worker.terminate();
    return baked;
  }).catch(() => baked);
  return { task, baked };
}

export async function robotPackage(key, onProgress, scenePath = robots[key].scene) {
  const cacheKey = `${key}:${scenePath}`;
  if (!robotCache.has(cacheKey)) {
    const task = (async () => {
      // 体积清单先到：整包总量从第一个字节起就是真实传输量，进度条不会"下完一个文件再跳总量"。
      await loadAssetSizes();

      // 预登记：先告诉进度条这个文件有多大（清单里的 .gz 传输字节 + 解压后字节），再开始下。
      const announce = (relativePath, file) => onProgress?.(declareAsset(relativePath), file);

      // 渲染网格：一个索引化二进制包（int16 量化 + meshopt 编码、无冗余法线）。
      // 它的路径由场景路径直接推出，和场景 XML 谁先到都不影响：先发出去，XML 那一跳
      // （跨洋链路实测 TTFB ~300 ms）不再把网格包串在后面——网格包正是场景阶段的关键路径尾巴。
      const directory = scenePath.slice(0, scenePath.lastIndexOf("/") + 1);
      announce(`${directory}meshes.bin`, "meshes.bin");
      const renderTask = fetchBinary(assetUrl(`${directory}meshes.bin`), (progress) => onProgress?.(progress, "meshes.bin"));
      renderTask.catch(() => {}); // XML 先失败时不让它变成未处理拒绝；真正的错误仍在下面抛出

      const xml = await fetchXml(scenePath);
      const document = new DOMParser().parseFromString(xml, "text/xml");
      if (document.querySelector("parsererror") || document.documentElement.tagName !== "mujoco") {
        throw new Error(tr("机器人场景 XML 无效：{0}", scenePath));
      }
      const meshDir = document.querySelector("compiler")?.getAttribute("meshdir") || "";
      const meshPrefix = meshDir === "." || !meshDir ? "" : `${meshDir}/`;
      const physics = stripVisualMeshes(xml);

      // 物理网格：仅碰撞 geom 仍引用的 STL，优先取 physics/ 下的低面数副本
      // （scripts/pack-physics-meshes.mjs 生成，几何偏差 ≤ 1 mm，脚掌等小件原样复制）。
      // 全分辨率 STL 会让 MuJoCo 编译期 WASM 堆峰值到 ~1.55 GB，贴住 wasm32 的 2 GB 上限，
      // 浏览器里抛 "engine error: Could not allocate memory"；副本把它压到 ~265 MB。
      // 与渲染网格互不依赖：先发起，渲染网格下载 / 解码期间碰撞网格已经在路上。
      const physicsTask = Promise.all(physics.physicsMeshFiles.map(async (file) => {
        const simplifiedPath = `${directory}physics/${file}`;
        announce(simplifiedPath, file);
        const simplified = await fetchOptional(assetUrl(simplifiedPath), (progress) => onProgress?.(progress, file));
        if (simplified) return { file, bytes: simplified };
        const fallbackPath = directory + meshPrefix + file;
        announce(fallbackPath, file);
        return { file, bytes: await fetchBinary(assetUrl(fallbackPath), (progress) => onProgress?.(progress, file)) };
      }));

      // 渲染网格：包已经在路上（与 XML 并行），这里只等它落盘并解码。
      const renderBytes = await renderTask;
      const render = await parseMeshPack(renderBytes);
      // 折痕法线：解码完就把每件网格交给 worker，与碰撞网格下载、MuJoCo 编译并行
      // （最大那台机器人实测 1.7 s，主线程原本要等它）。worker 不可用时 buildRobot 回退同步计算。
      const creased = startCreasedNormals(render);
      const meshes = await physicsTask;

      return { xml, document, render, meshes, physicsXml: physics.xml, creased };
    })();
    robotCache.set(cacheKey, task);
    task.catch(() => robotCache.delete(cacheKey));
  }
  return robotCache.get(cacheKey);
}

export function disposeRobot(group) {
  const materials = new Set();
  group.traverse((node) => {
    if (node.isMesh) for (const material of [node.material].flat()) materials.add(material);
  });
  materials.forEach((material) => material.dispose());
  group.clear();
}

export function buildRobot(asset) {
  if (!asset.renderMeshes) {
    asset.renderMeshes = new Map();
    // worker 预先算好的折痕法线（robotPackage 起算，main.js 在编译 MuJoCo 之后才等它）。
    // 缺哪件就哪件回退主线程同步算，两条路径结果一致。
    const baked = asset.creased?.baked;
    for (const [name, { positions, indices }] of asset.render) {
      const precomputed = baked?.get(name);
      let geometry;
      if (precomputed) {
        geometry = geometryFromCreased(precomputed);
      } else {
        const raw = new THREE.BufferGeometry();
        raw.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        raw.setIndex(new THREE.BufferAttribute(indices, 1));
        // 网格包不含法线：加载时补折痕法线（曲面平滑、硬边保留），替代原先的 flatShading。
        geometry = withCreasedNormals(raw);
      }
      asset.renderMeshes.set(name, new THREE.Mesh(geometry));
    }
  }
  const meshes = asset.renderMeshes;
  const document = asset.document || (asset.document = new DOMParser().parseFromString(asset.xml, "text/xml"));
  // 初始色取自默认皮肤的语义组底色，真正的配色由 applyAppearance 落到材质/分区色块上。
  const defaultBody = appearanceSkin(DEFAULT_APPEARANCE).groups?.body?.color || "#b8c0c8";
  const materialColors = {
    metal: defaultBody,
    white: appearanceSkin(DEFAULT_APPEARANCE).groups?.head?.color || defaultBody,
    gray: appearanceSkin(DEFAULT_APPEARANCE).groups?.legs?.color || defaultBody,
    black: "#20242a",
  };
  const group = new THREE.Group(), nodes = new Map();

  function visit(body) {
    const name = attribute(body, "name");
    if (!name) return;
    const node = new THREE.Group();
    // 具名节点是外观按连杆取色的依据（applyAppearance 向上找最近的具名祖先）。
    node.name = name;
    nodes.set(name, node);
    group.add(node);
    for (const geom of body.children) {
      if (geom.tagName !== "geom" || !geom.hasAttribute("mesh")) continue;
      // 同一网格同时存在视觉与碰撞副本时，只保留视觉副本。
      if (geom.getAttribute("contype") !== "0" && [...body.children].some((other) =>
        other !== geom && other.tagName === "geom" && other.getAttribute("mesh") === geom.getAttribute("mesh")
        && other.getAttribute("contype") === "0")) continue;
      if (asset.document.documentElement.getAttribute("model") === "mini3" && geom.getAttribute("class") === "collision") continue;
      const source = meshes.get(attribute(geom, "mesh"));
      if (!source) throw new Error(tr("缺少机器人网格：{0}", attribute(geom, "mesh")));
      const mesh = source.clone(true);
      if (attribute(geom, "mesh") === "head_Link.STL") mesh.name = "head_link";
      const rgba = vector(attribute(geom, "rgba"), 4, null);
      const materialRole = attribute(geom, "material") || null;
      // PBR 档位必须跟"这件是什么材质"走：多数 MJCF 不写 material，只给一个中性灰 rgba，
      // 之前这里只认 material 属性，于是所有零件都落到 PBR_DEFAULT——整机共用一套塑料参数。
      // 与 applyAppearance 的取色口径保持一致（material 优先，其次按灰阶归类）。
      const role = materialRole || (rgba ? shellKey([rgba[0], rgba[1], rgba[2]]) : null);
      const pbr = pbrFor(role);
      mesh.traverse((child) => {
        if (!child.isMesh) return;
        child.userData.paint = rgba ? null : materialRole;
        child.userData.paintBase = rgba ? [rgba[0], rgba[1], rgba[2]] : null;
        // PBR 档位跟着零件走：换皮肤只改颜色，不改粗糙度/金属度。
        child.userData.pbr = role;
        child.material = new THREE.MeshStandardMaterial({
          color: rgba ? new THREE.Color(rgba[0], rgba[1], rgba[2]) : materialColors[materialRole] ?? 0xb8c0c8,
          roughness: pbr.roughness,
          metalness: pbr.metalness,
        });
        child.castShadow = true;
      });
      applyTransform(mesh, geom);
      node.add(mesh);
    }
    for (const child of body.children) if (child.tagName === "body") visit(child);
  }

  for (const body of document.querySelectorAll("worldbody > body")) visit(body);
  return { group, nodes };
}
