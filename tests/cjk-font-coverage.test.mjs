// 随包的 Noto Sans SC 子集（缺字兜底）与三套缝合像素子集（界面全部文字）必须覆盖界面用字。
// 界面新增了字符而没重跑字体子集时，这里会报出来并给出修复命令（和 i18n 覆盖测试同一思路）。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectRendered, collectWanted, isHan } from "../scripts/cjk-charset.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fontDir = join(root, "public/fonts/noto-sans-sc");
const pixelDir = join(root, "public/fonts/fusion-pixel");
const FIX = "跑 npm run fonts:cjk 重新生成子集（工具会按需装到 node_modules/.cache/cjk-font）。";
const FIX_PIXEL = "跑 npm run fonts:pixel 重新生成三套像素子集（源字体解压到 .tmp/fontwork/，见 public/fonts/README.md）。";
// 像素体三个字面：字号档位不同，字符清单各一份。
const PIXEL_FACES = [
  ["fusion-pixel-12px-zh_hans.woff2", "characters-12px.md"],
  ["fusion-pixel-12px-mono-zh_hans.woff2", "characters-12px-mono.md"],
  ["fusion-pixel-10px-zh_hans.woff2", "characters-10px.md"],
];

const coveredBy = (manifestPath) => {
  assert.ok(existsSync(manifestPath), `缺字符清单 ${manifestPath}。`);
  const block = /```\r?\n([\s\S]*?)\r?\n```/.exec(readFileSync(manifestPath, "utf8"));
  assert.ok(block, `${manifestPath} 里没有字符清单（三个反引号的围栏）。`);
  // 只去掉换行：字符清单里有全角空格（U+3000），不能按 \s 一并剥掉。
  return new Set([...block[1].replace(/\r?\n/g, "")].map((ch) => ch.codePointAt(0)));
};

test("Noto Sans SC 子集的三个字重都在", () => {
  for (const name of ["noto-sans-sc-regular.woff2", "noto-sans-sc-semibold.woff2", "noto-sans-sc-bold.woff2"]) {
    assert.ok(existsSync(join(fontDir, name)), `缺 ${name}`);
  }
});

test("字体子集覆盖界面用字", () => {
  const covered = coveredBy(join(fontDir, "characters.md"));
  const wanted = collectWanted(root);
  const missing = [...wanted].filter((cp) => !covered.has(cp));
  const missingHan = missing.filter(isHan).map((cp) => String.fromCodePoint(cp));
  assert.deepEqual(missingHan, [], `界面里有这些汉字不在字体子集里：${missingHan.join("")}\n${FIX}`);
  assert.deepEqual(missing, [], `界面里有这些字符不在字体子集里：${missing.map((cp) => String.fromCodePoint(cp)).join(" ")}\n${FIX}`);
});

test("自托管字面都在", () => {
  const faces = [
    "doto/doto-latin-variable.woff2",
    ...PIXEL_FACES.map(([file]) => `fusion-pixel/${file}`),
  ];
  for (const face of faces) {
    const file = join(root, "public/fonts", face);
    assert.ok(existsSync(file), `缺 ${face}`);
    assert.ok(readFileSync(file).length > 1024, `${face} 体积异常`);
  }
});

test("三套像素子集都覆盖界面渲染的全部字符（缺字会掉回平滑的兜底字体）", () => {
  const rendered = [...collectRendered(root)];
  for (const [file, manifest] of PIXEL_FACES) {
    const covered = coveredBy(join(pixelDir, manifest));
    const missing = rendered.filter((cp) => !covered.has(cp)).map((cp) => String.fromCodePoint(cp));
    assert.deepEqual(missing, [], `${file} 缺这些界面字符：${missing.join(" ")}\n${FIX_PIXEL}`);
  }
});
