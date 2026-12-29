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
import { gzipSync } from "node:zlib";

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

// 运行时 fetchBinary 对任何非 .gz 路径都先探测 <path>.gz，public 里没有 .gz 兄弟文件的小文本
// （RL-JAX 策略 manifest）会先吃一次 404 再回退明文——线上实测白等 ~270 ms，还让 manifest
// 比权重晚到、成为关键路径。这里就地补一份预压缩副本；明文保留，给不支持 DecompressionStream
// 的浏览器兜底。只处理 .json，大二进制缺 .gz 的情况要人工决定，不在这里悄悄翻倍。
async function ensureGzipSibling(relativePath) {
  if (relativePath.endsWith(".gz")) return;
  const destination = join(output, ...relativePath.replace(/^\/+/, "").split("/"));
  if (!destination.endsWith(".json") || await exists(`${destination}.gz`)) return;
  await writeFile(`${destination}.gz`, gzipSync(await readFile(destination), { level: 9 }));
}

async function copyRobotAssets(robot) {
  const scenePath = robot.scene;
  const sceneFile = await readFile(join(publicRoot, ...scenePath.split("/")), "utf8");
  await copyPublicResource(scenePath);

  const sceneDirectory = posix.dirname(scenePath);
  // 渲染网格：单个索引化网格包。
  await copyPreferredAsset(posix.join(sceneDirectory, "meshes.bin"));
  // 物理网格：仅碰撞 geom 仍引用的网格，其余纯视觉网格不进入产物。
  // 优先取 physics/ 下的低面数副本（scripts/pack-physics-meshes.mjs 生成），
  // 副本缺失时回退原始 STL——全分辨率 STL 会让 MuJoCo 编译期 WASM 堆贴住 2 GB 上限。
  const meshDirectory = sceneFile.match(/<compiler\b[^>]*\bmeshdir="([^"]+)"/)?.[1] || "";
  const prefix = meshDirectory === "." ? "" : meshDirectory;
  for (const file of stripVisualMeshes(sceneFile).physicsMeshFiles) {
    const physicsPath = posix.join(sceneDirectory, "physics", file);
    const hasPhysicsCopy = await exists(join(publicRoot, ...physicsPath.split("/")))
      || await exists(join(publicRoot, ...`${physicsPath}.gz`.split("/")));
    await copyPreferredAsset(hasPhysicsCopy ? physicsPath : posix.join(sceneDirectory, prefix, file));
  }
}

// 仓库收敛为仿真器单页后，Vite 直接产出 dist-space/index.html，不再有 simulator/ 子目录。
const rootEntry = join(output, "index.html");
if (!(await exists(rootEntry))) throw new Error("Vite did not generate the simulator entry file");
for (const file of await readdir(join(output, "assets"))) {
  if (file.endsWith(".wasm")) await unlink(join(output, "assets", file));
}

for (const file of policies.bridgeWalk.recoveryFiles) await copyPreferredAsset(file);
const sceneOwners = new Map();
for (const item of [...Object.values(robots), ...Object.values(policies)]) {
  if (item.scene) sceneOwners.set(item.scene, item);
}
for (const item of sceneOwners.values()) await copyRobotAssets(item);
for (const policy of Object.values(policies)) {
  await copyPreferredAsset(policy.file.replace(/^\//, ""));
  await ensureGzipSibling(policy.file);
}
for (const policy of Object.values(policies)) {
  // RL-JAX 的原生 JS MLP 权重与 manifest：运行时按原路径 fetch，Space 必须显式携带。
  // 权重是 bf16 舍入后按 float32 存储的，gzip 能再省一半以上，所以同样优先取 .gz。
  for (const key of ["jsManifest", "jsWeights"]) {
    if (!policy[key]) continue;
    await copyPreferredAsset(policy[key].replace(/^\//, ""));
    await ensureGzipSibling(policy[key]);
  }
  if (policy.motionFile) await copyPreferredAsset(policy.motionFile.replace(/^\//, ""));
  // 动作跟踪一栏把多段参考动作收进 motions 列表（一个策略入口 + 动作下拉），
  // 这些资产同样得显式搬进 Space，否则线上切动作会 404 并回退到默认策略。
  for (const motion of policy.motions ?? []) {
    if (motion.file) await copyPreferredAsset(motion.file.replace(/^\//, ""));
  }
}
for (const asset of ["wasm/mujoco.wasm.gz", "wasm/ort-wasm-simd-threaded.wasm.gz"]) await copyPublicResource(asset);

// 体积清单：进度条靠它在下载开始前就知道整包的真实传输量（缺了只退回估算、不显示字节数）。
await copyPublicResource("asset-sizes.json");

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
// 自托管字体同理：缺了会静默回落到系统字体（汉字子集里没有的字反而看不出问题）。
// woff2 本体随后由 inlineFonts() 内联成一份 CSS 并从产物里删掉（HF 不接受非 LFS 的二进制文件）。
for (const family of ["fonts/doto", "fonts/google-sans-flex", "fonts/ibm-plex-mono", "fonts/fusion-pixel", "fonts/noto-sans-sc"]) {
  await copyDirectory(family);
}

const sourceHtml = await readFile(join(root, "index.html"), "utf8");
// 入口搬到仓库根目录后，页面里引用的是站点根绝对路径（/brand/…、/favicon.svg），
// 这里按同样的写法把它引用的品牌资源搬进 Space。
const referencedBrandAssets = new Set([
  ...[...sourceHtml.matchAll(/(?:src|href)="\/(brand\/[^"?#]+|favicon\.svg)"/g)].map((match) => match[1]),
]);
// Product appearance textures are resolved at runtime rather than referenced by index.html.
referencedBrandAssets.add("brand/zeroth-mark-cyan.png");
for (const asset of referencedBrandAssets) await copyPublicResource(asset);
await copyFile(join(root, ".gitattributes"), join(output, ".gitattributes"));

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

// 主 bundle 预压缩：HF 静态空间不对 JS 做 Content-Encoding 压缩，入口 chunk 只能原样传
// （实测 894 KB、跨洋 0.5–2.0 s）。这里旁出一份 .gz，index.html 改成解压后 import(blobURL)。
// blob 模块的 import.meta.url 解析不了相对路径（产物里 15 处用它定位 wasm / worker / 资源目录），
// 所以统一换成模块本该有的 URL——由加载器在 import 前设进 globalThis.__origoEntryUrl；
// 未压缩入口保留，解压任一步失败就回退直接 import 它。
//
// 字节直接内联进 HTML（base64 的 .gz）：入口是 LFS 资产，要先 302 跳到跨源 CDN 再等源站首字节，
// 线上实测这一跳 0.5–3.1 s（260 KB 的 chunk 经常比 2.6 MB 的 wasm 还晚到）；而 index.html 是普通
// blob、连接已经热着。放在 </body> 前：<head> 里的预取脚本照旧先跑，启动屏 DOM 也先解析完。
async function gzipEntryChunk() {
  const html = await readFile(rootEntry, "utf8");
  const match = html.match(/<script type="module" crossorigin src="(\/assets\/[^"]+\.js)"><\/script>/);
  if (!match) {
    console.log("[build] 未找到入口 script 标签，跳过主 bundle 预压缩");
    return;
  }
  const entryPath = match[1];
  const entryFile = join(output, ...entryPath.slice(1).split("/"));
  const source = await readFile(entryFile, "utf8");
  const rewritten = source.replaceAll("import.meta.url", "(globalThis.__origoEntryUrl||import.meta.url)");
  await writeFile(entryFile, rewritten);
  const gzipped = gzipSync(Buffer.from(rewritten, "utf8"), { level: 9 });
  await writeFile(`${entryFile}.gz`, gzipped);
  const loader = [
    `<script type="application/octet-stream" id="origoEntryGz">${gzipped.toString("base64")}</script>`,
    "<script type=\"module\">",
    `  const entry = ${JSON.stringify(entryPath)};`,
    "  globalThis.__origoEntryUrl = new URL(entry, document.baseURI).href;",
    "  let moduleUrl = entry;",
    "  try {",
    "    const payload = document.getElementById(\"origoEntryGz\")?.textContent?.trim();",
    "    if (globalThis.DecompressionStream) {",
    "      let stream;",
    "      if (payload) {",
    "        const binary = atob(payload);",
    "        const bytes = new Uint8Array(binary.length);",
    "        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);",
    "        stream = new Blob([bytes]).stream();",
    "      } else {",
    "        const response = await fetch(entry + \".gz\", { credentials: \"same-origin\" });",
    "        if (response.ok) stream = response.body;",
    "      }",
    "      if (stream) {",
    "        const code = await new Response(stream.pipeThrough(new DecompressionStream(\"gzip\"))).text();",
    "        moduleUrl = URL.createObjectURL(new Blob([code], { type: \"text/javascript\" }));",
    "      }",
    "    }",
    "  } catch { /* 回退未压缩入口 */ }",
    "  await import(moduleUrl);",
    "</script>",
  ].join("\n");
  if (!html.includes("</body>")) {
    console.log("[build] 产物里没有 </body>，跳过入口内联");
    return;
  }
  // 去掉原来的入口 script 标签（内联后不需要再请求），把加载器挂到 body 末尾。
  const stripped = html.replace(match[0], () => "");
  await writeFile(rootEntry, stripped.replace("</body>", () => `${loader}\n  </body>`));
  const raw = Buffer.byteLength(rewritten);
  console.log(`[build] 主 bundle 预压缩并内联：${(raw / 1024).toFixed(1)} KB → ${(gzipped.length / 1024).toFixed(1)} KB（-${(100 - (gzipped.length / raw) * 100).toFixed(0)}%），base64 ${(gzipped.toString("base64").length / 1024).toFixed(1)} KB 进 index.html`);
}

// 启动预取清单：index.html 的内联脚本据此在主 bundle 还在下载 / 装配时就把机器人包发出去。
// 文件清单与 copyRobotAssets 同源（场景 XML + 网格包 + 碰撞网格），URL 取运行时真正会请求的那个
// （有 .gz 兄弟文件就带 .gz，与 fetchBinary 的探测顺序一致）。
async function preferredUrl(relativePath) {
  return (await exists(join(publicRoot, ...`${relativePath}.gz`.split("/")))) ? `${relativePath}.gz` : relativePath;
}

async function bootFilesFor(scenePath) {
  const files = [scenePath]; // 场景 XML 走明文（fetchXml 不探 .gz）
  const sceneDirectory = posix.dirname(scenePath);
  files.push(await preferredUrl(posix.join(sceneDirectory, "meshes.bin")));
  const sceneFile = await readFile(join(publicRoot, ...scenePath.split("/")), "utf8");
  const meshDirectory = sceneFile.match(/<compiler\b[^>]*\bmeshdir="([^"]+)"/)?.[1] || "";
  const prefix = meshDirectory === "." ? "" : meshDirectory;
  for (const file of stripVisualMeshes(sceneFile).physicsMeshFiles) {
    const physicsPath = posix.join(sceneDirectory, "physics", file);
    const hasPhysicsCopy = await exists(join(publicRoot, ...physicsPath.split("/")))
      || await exists(join(publicRoot, ...`${physicsPath}.gz`.split("/")));
    files.push(await preferredUrl(hasPhysicsCopy ? physicsPath : posix.join(sceneDirectory, prefix, file)));
  }
  return files;
}

// LFS 资产（.gz / .wasm / .bin / sarasa 字体）由 static.hf.space 302 跳到跨源 CDN，
// 每次冷启动都要现付一次连接建立（实测 conn 230 + ssl 229 ≈ 459 ms）。preconnect 把它挪到
// HTML 解析期，与 302 那一跳并行；主机名不对时只是一条闲置连接，无副作用。
const LFS_CDN_ORIGIN = "https://us.aws.cdn.hf.co";

// ≤ 4 KB 的资产直接把字节写进启动清单：LFS 资产要 302 跳到跨源 CDN 再等源站首字节，
// 线上实测一个 180 B 的碰撞 STL 也要 0.6–2.8 s，这点字节不值得一条请求。
// 全局预算 64 KB（base64 后约 85 KB 进 index.html），默认机型的场景排在最前面先占预算。
const INLINE_MAX_BYTES = 4096;
const INLINE_BUDGET_BYTES = 64 * 1024;

async function injectBootHints() {
  const robotScenes = {};
  for (const [key, robot] of Object.entries(robots)) {
    robotScenes[key] = policies[robot.defaultPolicy]?.scene || robot.scene;
  }
  const policyScenes = {};
  for (const [key, policy] of Object.entries(policies)) {
    if (!policy.robot || !robots[policy.robot]) continue;
    const scene = policy.scene || robots[policy.robot].scene;
    // 场景与该机型默认场景相同的策略不用列：内联脚本回退到 robots[robot] 得到的是同一个场景。
    if (scene === robotScenes[policy.robot]) continue;
    policyScenes[key] = [policy.robot, scene];
  }
  // 默认机型与 src/simulator/main.js 的 activeRobotKey 初值保持一致。
  const defaultRobot = "m1Edu";
  const defaultScene = robotScenes[defaultRobot];
  const scenePaths = [...new Set([...Object.values(robotScenes), ...Object.values(policyScenes).map((row) => row[1])])]
    .sort((left, right) => (left === defaultScene ? -1 : right === defaultScene ? 1 : 0));
  const files = {};
  const inline = {};
  let inlineBudget = INLINE_BUDGET_BYTES;
  for (const scenePath of scenePaths) {
    const kept = [];
    for (const path of await bootFilesFor(scenePath)) {
      const onDisk = join(publicRoot, ...path.split("/"));
      const size = (await stat(onDisk)).size;
      if (size <= INLINE_MAX_BYTES && inlineBudget - size >= 0) {
        inline[path] = (await readFile(onDisk)).toString("base64");
        inlineBudget -= size;
      } else {
        kept.push(path);
      }
    }
    files[scenePath] = kept;
  }
  const manifest = { defaultRobot, robots: robotScenes, policies: policyScenes, files, inline };
  const html = await readFile(rootEntry, "utf8");
  if (html.includes("window.__bootPackage = {")) {
    console.log("[build] 启动清单已在产物里，跳过注入");
    return;
  }
  // 标记由 index.html 显式提供，不再猜内联脚本上方那句话的文案：
  // 之前匹配的注释被改写后这里静默跳过，Space 的 __bootPackage 一直没注入
  // （预取只剩 mujoco wasm）。
  const marker = "<!-- boot-prefetch-manifest";
  const markerAt = html.indexOf(marker);
  if (markerAt === -1) {
    throw new Error("未找到 boot-prefetch-manifest 标记：Space 构建会失去 __bootPackage，拒绝静默降级");
  }
  const markerEnd = html.indexOf("-->", markerAt);
  if (markerEnd === -1) throw new Error("boot-prefetch-manifest 标记缺少结束 -->");
  const insertAt = markerEnd + 3;
  const hints = [
    `<!-- LFS 资产 302 跳转的跨源 CDN：连接建立挪到 HTML 解析期，与 302 往返并行（实测省 ~459 ms）。 -->`,
    `<link rel="preconnect" href="${LFS_CDN_ORIGIN}" crossorigin />`,
    `<script>window.__bootPackage = ${JSON.stringify(manifest)};</script>`,
  ].join("\n    ");
  await writeFile(rootEntry, `${html.slice(0, insertAt)}\n    ${hints}${html.slice(insertAt)}`);
  const count = Object.values(files).reduce((sum, list) => sum + list.length, 0);
  const inlineBytes = Object.values(inline).reduce((sum, value) => sum + Math.ceil((value.length * 3) / 4), 0);
  console.log(`[build] 启动预取清单：${Object.keys(files).length} 个场景 / ${count} 个文件，preconnect ${LFS_CDN_ORIGIN}；小文件内联 ${Object.keys(inline).length} 个 / ${(inlineBytes / 1024).toFixed(1)} KB`);
}

// 自托管字体：HF 的 pre-receive 钩子拒绝非 LFS 的二进制文件（woff2 推不上去），而 LFS/Xet 那一跳
// 让首屏汉字晚 2–3.7 s 才到（线上实测汉字 4.4–5.3 s，拉丁字体 1.9–2.6 s 就到）。所有 woff2 以
// base64 内联进一份独立 CSS（纯文本、普通 blob），用 media="print" 延后加载：主 CSS 与首屏不受
// 影响，字体随这份 CSS 到达，不再走 302 跳转。woff2 本体从产物里删掉，Space 不再带这些 LFS 对象。
async function inlineFonts() {
  const cssName = (await readdir(join(output, "assets"))).find((file) => file.endsWith(".css"));
  if (!cssName) {
    console.log("[build] 产物里没有 CSS，跳过字体内联");
    return;
  }
  const cssFile = join(output, "assets", cssName);
  const css = await readFile(cssFile, "utf8");
  const blocks = [...css.matchAll(/@font-face\s*\{[^}]*\}/g)]
    .map((match) => match[0])
    .filter((block) => /url\(\s*["']?\/fonts\/[^)"']*\.woff2["']?\s*\)/.test(block));
  if (!blocks.length) {
    console.log("[build] CSS 里没有自托管字体声明，跳过内联");
    return;
  }
  const inlined = [];
  let stripped = css;
  let bytes = 0;
  for (const block of blocks) {
    const url = block.match(/url\(\s*["']?([^)"']*\.woff2)["']?\s*\)/)?.[1];
    if (!url) continue;
    const file = join(output, ...url.replace(/^\/+/, "").split("/"));
    if (!(await exists(file))) {
      console.log(`[build] 产物里缺少 ${url}，跳过该字重`);
      continue;
    }
    const source = await readFile(file);
    bytes += source.length;
    inlined.push(block.replace(/url\([^)]*\)/, `url("data:font/woff2;base64,${source.toString("base64")}")`));
    stripped = stripped.replace(block, () => "");
    await unlink(file);
  }
  if (!inlined.length) return;
  const fontCss = [
    "/* 自托管字体，全部 SIL Open Font License 1.1（许可全文见仓库 public/fonts/*/OFL.md）：",
    "   Doto、缝合像素 12px 比例 / 12px 等宽 / 10px 比例（Fusion Pixel Font）、Noto Sans SC 子集。",
    "   由 scripts/finalize-space-build.mjs 生成：HF 不接受非 LFS 的二进制文件，这里以 base64 内联。 */",
    ...inlined,
    "",
  ].join("\n");
  const fontCssFile = join(output, "fonts", "fonts.css");
  await writeFile(fontCssFile, fontCss);
  await writeFile(cssFile, stripped);
  const html = await readFile(rootEntry, "utf8");
  const link = `<link rel="stylesheet" href="/fonts/fonts.css" media="print" onload="this.media='all'" />`;
  if (!html.includes("</head>")) {
    console.log("[build] 产物里没有 </head>，跳过字体 CSS 链接注入");
    return;
  }
  await writeFile(rootEntry, html.replace("</head>", () => `  ${link}\n  </head>`));
  console.log(`[build] 字体内联：${inlined.length} 个字面 ${(bytes / 1024).toFixed(1)} KB → fonts/fonts.css（${(Buffer.byteLength(fontCss) / 1024).toFixed(1)} KB），主 CSS 去掉对应声明`);
}

await gzipEntryChunk();
await injectBootHints();
await inlineFonts();

console.log(`[build] finalized Simulator-only Space output at ${output}`);
