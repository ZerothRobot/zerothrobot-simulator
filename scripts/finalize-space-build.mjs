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

const simulatorEntry = join(output, "simulator/index.html");
const rootEntry = join(output, "index.html");
if (!(await exists(simulatorEntry))) throw new Error("Vite did not generate the Simulator entry file");
await rename(simulatorEntry, rootEntry);
await rm(join(output, "simulator"), { recursive: true, force: true });
for (const file of await readdir(join(output, "assets"))) {
  if (file.endsWith(".wasm")) await unlink(join(output, "assets", file));
}

for (const robot of Object.values(robots)) await copyRobotAssets(robot);
for (const policy of Object.values(policies)) await copyPreferredAsset(policy.file.replace(/^\//, ""));
for (const policy of Object.values(policies)) {
  if (policy.motionFile) await copyPublicResource(policy.motionFile.replace(/^\//, ""));
}
for (const asset of ["wasm/mujoco.wasm.gz", "wasm/ort-wasm-simd-threaded.wasm.gz"]) await copyPublicResource(asset);

const sourceHtml = await readFile(join(root, "simulator/index.html"), "utf8");
const referencedBrandAssets = new Set([
  ...[...sourceHtml.matchAll(/(?:src|href)="\.\.\/(brand\/[^"?#]+|favicon\.svg)"/g)].map((match) => match[1]),
]);
for (const asset of referencedBrandAssets) await copyPublicResource(asset);

// Space 把 simulator/index.html 提到根目录后，指向站点根的原相对路径要改成根绝对路径，
// 否则 favicon、品牌图与返回站点的链接在 Space 上全部 404。
const entryHtml = await readFile(rootEntry, "utf8");
const rewritten = entryHtml.replaceAll('"../', '"/');
if (rewritten !== entryHtml) await writeFile(rootEntry, rewritten);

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
