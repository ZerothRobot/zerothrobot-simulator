// 生成随包的三套缝合像素字体子集（Fusion Pixel Font，OFL-1.1）：
//   12px 比例宽（正文与展示标题的汉字）、12px 等宽（读数与标签）、10px 比例宽（20 / 30px 的小标题）。
// 只保留界面实际渲染的字符（scripts/cjk-charset.mjs 的 collectRendered：汉字、拉丁、希腊字母、符号都收），
// 像素体没覆盖的字符才会落回 Noto Sans SC——覆盖测试会盯着这件事。
//
// 用法：
//   node scripts/build-pixel-cjk-font.mjs [--no-install] [--out=<目录>]
//   node scripts/build-pixel-cjk-font.mjs --src-12p=<…> --src-12m=<…> --src-10p=<…>
// 源字体（27–49 MB）不进仓库：界面文案新增字符时，从发行页下载后重跑一次。
//   https://github.com/TakWolf/fusion-pixel-font/releases
//     → fusion-pixel-font-{12px-proportional,12px-monospaced,10px-proportional}-ttf-v*.zip
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { collectRendered, isHan } from "./cjk-charset.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const OUT = path.resolve(flag("out", path.join(ROOT, "public/fonts/fusion-pixel")));
const CACHE = path.join(ROOT, "node_modules/.cache/cjk-font");
const PACKAGES = ["subset-font@2.10.0", "fontkit@3.0.0"];
const fontwork = path.join(ROOT, ".tmp/fontwork");
const FACES = [
  {
    title: "Fusion Pixel 12px 比例宽",
    out: "fusion-pixel-12px-zh_hans.woff2",
    manifest: "characters-12px.md",
    asset: "fusion-pixel-font-12px-proportional-ttf",
    src: path.resolve(flag("src-12p", path.join(fontwork, "fusion/fusion-pixel-12px-proportional-zh_hans.ttf"))),
  },
  {
    title: "Fusion Pixel 12px 等宽",
    out: "fusion-pixel-12px-mono-zh_hans.woff2",
    manifest: "characters-12px-mono.md",
    asset: "fusion-pixel-font-12px-monospaced-ttf",
    src: path.resolve(flag("src-12m", path.join(fontwork, "fusion-12m/fusion-pixel-12px-monospaced-zh_hans.ttf"))),
  },
  {
    title: "Fusion Pixel 10px 比例宽",
    out: "fusion-pixel-10px-zh_hans.woff2",
    manifest: "characters-10px.md",
    asset: "fusion-pixel-font-10px-proportional-ttf",
    src: path.resolve(flag("src-10p", path.join(fontwork, "fusion-10p/fusion-pixel-10px-proportional-zh_hans.ttf"))),
  },
];

const missing = FACES.filter((face) => !existsSync(face.src));
if (missing.length) {
  console.error(`找不到源字体：\n${missing.map((face) => `  ${face.src}\n    从 https://github.com/TakWolf/fusion-pixel-font/releases 下载 ${face.asset}-v*.zip，解压后用 --src-${face.asset.includes("12px-proportional") ? "12p" : face.asset.includes("12px-monospaced") ? "12m" : "10p"}= 指到 zh_hans.ttf`).join("\n")}`);
  process.exit(1);
}

const resolveFrom = (dir) => {
  try {
    const require = createRequire(path.join(dir, "noop.js"));
    require.resolve("subset-font");
    require.resolve("fontkit");
    return require;
  } catch {
    return null;
  }
};
const candidates = [];
if (flag("modules")) candidates.push(path.resolve(flag("modules")));
candidates.push(path.join(ROOT, "node_modules"), path.join(CACHE, "node_modules"));
let modulesDir = candidates.find((dir) => resolveFrom(dir));
if (!modulesDir) {
  if (argv.includes("--no-install")) {
    console.error("找不到字体工具（subset-font / fontkit）。");
    process.exit(1);
  }
  console.log(`缺字体工具，装到 ${path.relative(ROOT, CACHE)}（不进 package.json）…`);
  execFileSync("npm", ["install", "--no-save", "--no-audit", "--no-fund", "--prefix", CACHE, ...PACKAGES], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  modulesDir = path.join(CACHE, "node_modules");
  if (!resolveFrom(modulesDir)) {
    console.error("装完仍然解析不到字体工具，检查网络后重试。");
    process.exit(1);
  }
}
const require = createRequire(path.join(modulesDir, "noop.js"));
const importFrom = (specifier) => import(pathToFileURL(require.resolve(specifier)).href);
const fontkit = await importFrom("fontkit");
const { default: subsetFont } = await importFrom("subset-font");

const wanted = collectRendered(ROOT);
const hanzi = [...wanted].filter(isHan).length;
console.log(`目标字符 ${wanted.size} 个（汉字 ${hanzi}）`);
const text = [...wanted].map((cp) => String.fromCodePoint(cp)).join("");

mkdirSync(OUT, { recursive: true });
for (const face of FACES) {
  const source = readFileSync(face.src);
  const woff2 = await subsetFont(source, text, { targetFormat: "woff2" });
  const target = path.join(OUT, face.out);
  writeFileSync(target, woff2);
  const check = fontkit.openSync(target);
  const covered = [...wanted].filter((cp) => check.characterSet.includes(cp)).sort((a, b) => a - b);
  const lost = [...wanted].filter((cp) => !check.characterSet.includes(cp));
  const lostHan = lost.filter(isHan);
  console.log(`${face.out}：${(source.length / 1024).toFixed(0)} KB → ${(woff2.length / 1024).toFixed(0)} KB，回读缺 ${lost.length}${lost.length ? `（${lost.map((cp) => String.fromCodePoint(cp)).join(" ")}）` : ""}`);
  if (lostHan.length) {
    console.error(`缺汉字 ${lostHan.length} 个：${lostHan.map((cp) => String.fromCodePoint(cp)).join("")}`);
    process.exitCode = 1;
  }

  // 字符清单：覆盖测试读它，不解析字体。放在字体目录里、叫 .md，Space 打包时会跳过。
  const lines = [];
  for (let index = 0; index < covered.length; index += 100) lines.push(covered.slice(index, index + 100).map((cp) => String.fromCodePoint(cp)).join(""));
  const manifest = [
    "<!-- 由 scripts/build-pixel-cjk-font.mjs 生成，勿手改：界面新增字符后重跑该脚本。 -->",
    `# ${face.title} 子集覆盖的字符`,
    "",
    `共 ${covered.length} 个（汉字 ${covered.filter((cp) => isHan(cp)).length} 个）。tests/cjk-font-coverage.test.mjs 会核对界面用字是否都在里面。`,
    "",
    "```",
    ...lines,
    "```",
    "",
  ].join("\n");
  writeFileSync(path.join(OUT, face.manifest), manifest);
  console.log(`${face.manifest}：${covered.length} 个字符`);

  // 许可文件跟着字体走（源包解压后 OFL.txt 就在 TTF 旁边）。落盘用 .md：本机 DLP 会把写进项目目录的
  // .txt 许可文件加密成乱码，.md 不会；许可正文一字不改。
  const license = path.join(path.dirname(face.src), "OFL.txt");
  if (existsSync(license)) copyFileSync(license, path.join(OUT, "OFL.md"));
}
