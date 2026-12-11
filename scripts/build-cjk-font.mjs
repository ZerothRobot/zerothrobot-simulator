// 生成随包的 Noto Sans SC 子集（思源黑体，OFL-1.1）：只保留界面实际用到的汉字 + 常用全角标点。
//
// 一条命令：
//   npm run fonts:cjk
// 界面文案新增了汉字时（tests/cjk-font-coverage.test.mjs 会报出来）跑一次即可。
// 工具与源字体（9 个字重共 91 MB）不进 package.json：缺了就在 node_modules/.cache/cjk-font 里
// 按需装一次，不给每次 npm ci 加负担。源字体已装在别处时用 --modules 指过去：
//   node scripts/build-cjk-font.mjs --modules=.tmp/fontwork/node_modules
//   node scripts/build-cjk-font.mjs --no-install        # 只用现成依赖，不联网装
//
// 子集化用 harfbuzz（subset-font），写完用 fontkit 回读自检：少一个字都会报出来。
// 字符口径见 scripts/cjk-charset.mjs（与覆盖测试共用）。
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { collectWanted, isHan } from "./cjk-charset.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const OUT = path.resolve(flag("out", path.join(ROOT, "public/fonts/noto-sans-sc")));
const CACHE = path.join(ROOT, "node_modules/.cache/cjk-font");
const PACKAGES = ["subset-font@2.10.0", "fontkit@3.0.0", "@expo-google-fonts/noto-sans-sc@0.4.4"];

const resolveFrom = (dir) => {
  try {
    const require = createRequire(path.join(dir, "noop.js"));
    require.resolve("subset-font");
    require.resolve("fontkit");
    require.resolve("@expo-google-fonts/noto-sans-sc");
    return require;
  } catch {
    return null;
  }
};

// modules 目录 = 直接装着包的那一层（--modules 指的是 node_modules 本身）。
const candidates = [];
if (flag("modules")) candidates.push(path.resolve(flag("modules")));
candidates.push(path.join(ROOT, "node_modules"), path.join(CACHE, "node_modules"));
let modulesDir = candidates.find((dir) => resolveFrom(dir));
if (!modulesDir) {
  if (argv.includes("--no-install")) {
    console.error("找不到字体工具（subset-font / fontkit / @expo-google-fonts/noto-sans-sc）。");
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
const SRC = path.join(modulesDir, "@expo-google-fonts/noto-sans-sc");
const importFrom = (specifier) => import(pathToFileURL(require.resolve(specifier)).href);
const fontkit = await importFrom("fontkit");
const { default: subsetFont } = await importFrom("subset-font");

const wanted = collectWanted(ROOT);
const hanzi = [...wanted].filter(isHan).length;
console.log(`目标字符 ${wanted.size} 个（汉字 ${hanzi}）`);
const text = [...wanted].map((cp) => String.fromCodePoint(cp)).join("");

const WEIGHTS = [
  { file: "400Regular/NotoSansSC_400Regular.ttf", out: "noto-sans-sc-regular.woff2" },
  { file: "600SemiBold/NotoSansSC_600SemiBold.ttf", out: "noto-sans-sc-semibold.woff2" },
  { file: "700Bold/NotoSansSC_700Bold.ttf", out: "noto-sans-sc-bold.woff2" },
];

mkdirSync(OUT, { recursive: true });
for (const { file, out } of WEIGHTS) {
  const source = readFileSync(path.join(SRC, file));
  const woff2 = await subsetFont(source, text, { targetFormat: "woff2" });
  const target = path.join(OUT, out);
  writeFileSync(target, woff2);
  const check = fontkit.openSync(target);
  const lost = [...wanted].filter((cp) => !check.characterSet.includes(cp));
  console.log(`${out}：${(source.length / 1024).toFixed(0)} KB → ${(woff2.length / 1024).toFixed(0)} KB，回读缺 ${lost.length}${lost.length ? `（${lost.map((cp) => String.fromCodePoint(cp)).join("")}）` : ""}`);
  if (lost.length) process.exitCode = 1;
}

// 字符清单：覆盖测试读它，不解析字体。放在字体目录里、叫 .md，Space 打包时会跳过。
const sorted = [...wanted].sort((a, b) => a - b).map((cp) => String.fromCodePoint(cp));
const lines = [];
for (let index = 0; index < sorted.length; index += 100) lines.push(sorted.slice(index, index + 100).join(""));
const manifest = [
  "<!-- 由 scripts/build-cjk-font.mjs 生成，勿手改：界面新增汉字后跑 npm run fonts:cjk。 -->",
  "# Noto Sans SC 子集覆盖的字符",
  "",
  `共 ${wanted.size} 个（汉字 ${hanzi} 个）。tests/cjk-font-coverage.test.mjs 会核对界面用字是否都在里面。`,
  "",
  "```",
  ...lines,
  "```",
  "",
].join("\n");
writeFileSync(path.join(OUT, "characters.md"), manifest);
console.log(`characters.md：${sorted.length} 个字符`);
