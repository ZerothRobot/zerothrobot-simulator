// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    将 Simulator 单页构建整理为 Hugging Face Space 静态产物。
 *    根据机器人与策略配置复制运行所需资源，不复制网站和文档文件。
 *
 * 用法：
 *    node scripts/finalize-space-build.mjs
 */

import { copyFile, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { policies, robots } from "../src/simulator/config.js";
import { stripVisualMeshes } from "../src/simulator/physics-xml.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, "dist-space");
const publicRoot = join(root, "public");

async function exists(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function copyPublicResource(relativePath) {
  const normalized = posix.normalize(relativePath).replace(/^\/+/, "");
  const source = resolve(publicRoot, normalized);
  if (!source.startsWith(`${publicRoot}${sep}`) || !(await exists(source))) {
    throw new Error(`Missing Space asset: public/${normalized}`);
  }
  const destination = join(output, ...normalized.split("/"));
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
}

async function copyPreferredAsset(relativePath) {
  const compressedPath = `${relativePath}.gz`;
  await copyPublicResource(await exists(join(publicRoot, ...compressedPath.split("/"))) ? compressedPath : relativePath);
}

async function copyRobotAssets(robot) {
  const scenePath = robot.scene;
  const sceneFile = await readFile(join(publicRoot, ...scenePath.split("/")), "utf8");
  await copyPublicResource(scenePath);

  const sceneDirectory = posix.dirname(scenePath);
  // 渲染网格：单个索引化网格包。
  await copyPreferredAsset(posix.join(sceneDirectory, "meshes.bin"));
  // 物理网格：仅碰撞 geom 仍引用的 STL，其余纯视觉网格不进入产物。
  const meshDirectory = sceneFile.match(/<compiler\b[^>]*\bmeshdir="([^"]+)"/)?.[1] || "";
  const prefix = meshDirectory === "." ? "" : meshDirectory;
  for (const file of stripVisualMeshes(sceneFile).physicsMeshFiles) {
    await copyPreferredAsset(posix.join(sceneDirectory, prefix, file));
  }
}

// 仓库收敛为仿真器单页后，Vite 直接产出 dist-space/index.html，不再有 simulator/ 子目录。
const rootEntry = join(output, "index.html");
if (!(await exists(rootEntry))) throw new Error("Vite did not generate the simulator entry file");
for (const file of await readdir(join(output, "assets"))) {
  if (file.endsWith(".wasm")) await unlink(join(output, "assets", file));
}

const sceneOwners = new Map();
for (const item of [...Object.values(robots), ...Object.values(policies)]) {
  if (item.scene) sceneOwners.set(item.scene, item);
}
for (const item of sceneOwners.values()) await copyRobotAssets(item);
for (const policy of Object.values(policies)) await copyPreferredAsset(policy.file.replace(/^\//, ""));
for (const policy of Object.values(policies)) {
  // RL-JAX 的原生 JS MLP 权重与 manifest：运行时按原路径 fetch，Space 必须显式携带。
  for (const key of ["jsManifest", "jsWeights"]) {
    if (policy[key]) await copyPublicResource(policy[key].replace(/^\//, ""));
  }
  if (policy.motionFile) await copyPublicResource(policy.motionFile.replace(/^\//, ""));
  // 动作跟踪一栏把多段参考动作收进 motions 列表（一个策略入口 + 动作下拉），
  // 这些资产同样得显式搬进 Space，否则线上切动作会 404 并回退到默认策略。
  for (const motion of policy.motions ?? []) {
    if (motion.file) await copyPublicResource(motion.file.replace(/^\//, ""));
  }
}
for (const asset of ["wasm/mujoco.wasm.gz", "wasm/ort-wasm-simd-threaded.wasm.gz"]) await copyPublicResource(asset);

// 外观缩略图：外观卡片的真实渲染图。漏了这一步，Space 上只剩三段色块占位
// （publicDir 在 space 配置里是关的，public 下的东西都得显式搬）。
// 缩略图现在是 previews/<机器人>/<皮肤>.png 的嵌套结构，必须整目录递归复制。
await copyDirectory("previews");

// 足球场贴图同理：缺了球门草地就退化成纯色（silent 404）。
async function copyDirectory(relativeDirectory) {
  for (const entry of await readdir(join(publicRoot, ...relativeDirectory.split("/")), { withFileTypes: true })) {
    const next = posix.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) await copyDirectory(next);
    else if (!entry.name.endsWith(".md")) await copyPublicResource(next);
  }
}
await copyDirectory("textures/soccer");
// 中文字体分片同理：缺了会静默回落到系统字体（子集里没有的字反而看不出问题）。
await copyDirectory("fonts/sarasa");

const sourceHtml = await readFile(join(root, "index.html"), "utf8");
// 入口搬到仓库根目录后，页面里引用的是站点根绝对路径（/brand/…、/favicon.svg），
// 这里按同样的写法把它引用的品牌资源搬进 Space。
const referencedBrandAssets = new Set([
  ...[...sourceHtml.matchAll(/(?:src|href)="\/(brand\/[^"?#]+|favicon\.svg)"/g)].map((match) => match[1]),
]);
for (const asset of referencedBrandAssets) await copyPublicResource(asset);

// Hugging Face Space 需要 README 的 YAML 头声明 SDK，否则会按默认（非 static）加载。
const spaceReadme = [
  "---",
  "title: ZerothRobot Simulator",
  "emoji: 🤖",
  "colorFrom: blue",
  "colorTo: indigo",
  "sdk: static",
  "app_file: index.html",
  "pinned: false",
  "short_description: 浏览器内运行 Zeroth 机器人策略仿真",
  "---",
  "",
  "# ZerothRobot Simulator",
  "",
  "浏览器内运行 Zeroth 机器人仿真的静态站点：MuJoCo WASM 物理 + ONNX Runtime Web 策略推理 + Three.js 渲染。",
  "",
  "由 `origo-web` 的 `npm run build:space` 生成，请勿手动编辑。",
  "",
].join("\n");
await writeFile(join(output, "README.md"), spaceReadme);

console.log(`[build] finalized Simulator-only Space output at ${output}`);
