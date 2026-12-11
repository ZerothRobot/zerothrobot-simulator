// 界面用字收集：build-cjk-font.mjs（生成 Noto Sans SC 子集）、
// build-pixel-cjk-font.mjs（生成缝合像素子集）和 tests/cjk-font-coverage.test.mjs（查漏）共用，
// 两边必须同一套口径。
//
//   collectWanted   只收「会渲染出来」的汉字 + 常用全角标点（Noto 子集的口径）。
//   collectRendered 收「会渲染出来」的全部字符（像素体子集的口径：拉丁、希腊字母、符号都要）。
//
// 注释里的字不进子集（按 AST / 标签剥离，不靠 `//` 猜，URL 里的双斜杠不会误伤）。
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import * as acorn from "acorn";

const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
// 常用全角标点与符号（汉字字体负责它们；拉丁符号走随包的拉丁字体）。
const PUNCT = "　、。〈〉《》「」『』【】〔〕〖〗！＂＃＄％＆＇（）＊＋，－．／：；＜＝＞？＠［＼］＾＿｀｛｜｝～￥·—…‘’“”•→←↑↓↔×÷±≈≤≥°′″‰§¶†‡※★☆●○◆◇■□▲△▼▽✓";
// 像素体子集的兜底字符：可打印 ASCII 之外，界面里可能出现但不一定写死在源码里的希腊字母与符号
// （遥测单位、姿态读数、图标占位）。子集里带上它们，动态拼出来的读数不会突然掉回系统字体。
// 只列像素体确实有的字符：缝合像素没有 − ≤ ≥ ≈ ✓ ⟲ ⤡（用到它们时覆盖测试会报出来）。
const EXTRA = "ωΣπμΔΩαβγθλ·…—–→←↑↓↔×÷±°′″‰★☆●○◆◇■□▲△▼▽⛶◎↺↻";

export const isHan = (cp) => (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff);

const walk = (dir, files, matches) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files, matches);
    else if (matches(entry.name)) files.push(full);
  }
};

// 逐段访问「会渲染出来」的文本：JS 的字符串字面量与模板片段、index.html 的文本与属性、
// CSS 的 content 串（去注释）。不上界面的位置沿用 tests/i18n-coverage.test.mjs 的同一套指令：
// `// i18n-ignore-prop: note`（工程记录）、`// i18n-ignore`（单行）、`// i18n-data-keys: <json> <字段>`
// （反过来：JSON 数据里的这个字段会上界面）。
const eachRenderedText = (root, visit) => {
  // 1) JS：字符串字面量与模板片段（注释、标识符、正则都不渲染）。
  const jsFiles = [];
  walk(path.join(root, "src/simulator"), jsFiles, (name) => /\.(js|mjs)$/.test(name));
  for (const file of jsFiles) {
    const source = readFileSync(file, "utf8");
    const lines = source.split("\n");
    const ignoreProps = new Set();
    for (const match of source.matchAll(/i18n-ignore-prop:\s*([\w, ]+)/g)) {
      match[1].split(",").map((name) => name.trim()).filter(Boolean).forEach((name) => ignoreProps.add(name));
    }
    const lineIgnored = (line) => (lines[line - 1] || "").includes("i18n-ignore");
    const propName = (parent) => (parent?.type === "Property" && !parent.computed ? parent.key.name ?? parent.key.value : undefined);
    for (const match of source.matchAll(/i18n-data-keys:\s*([\w./-]+)\s+(\w+)/g)) {
      const data = JSON.parse(readFileSync(path.join(root, "src/simulator", match[1]), "utf8"));
      const collect = (node) => {
        if (Array.isArray(node)) {
          node.forEach(collect);
          return;
        }
        if (!node || typeof node !== "object") return;
        for (const [key, value] of Object.entries(node)) {
          if (key === match[2] && typeof value === "string") visit(value);
          else collect(value);
        }
      };
      collect(data);
    }
    let ast;
    try {
      ast = acorn.parse(source, { ecmaVersion: "latest", sourceType: "module", locations: true });
    } catch {
      // 解析不了就退回整文件扫描：宁可多收几个字，也不要漏。
      visit(source);
      continue;
    }
    const walkAst = (node, parent) => {
      if (!node || typeof node.type !== "string") return;
      const skipped = ignoreProps.has(propName(parent)) || lineIgnored(node.loc?.start?.line ?? 0);
      if (!skipped) {
        if (node.type === "Literal" && typeof node.value === "string") visit(node.value);
        else if (node.type === "TemplateLiteral") node.quasis.forEach((quasi) => visit(quasi.value.cooked ?? quasi.value.raw));
      }
      for (const key of Object.keys(node)) {
        if (key === "loc" || key === "range") continue;
        const value = node[key];
        if (Array.isArray(value)) value.forEach((child) => walkAst(child, node));
        else if (value && typeof value.type === "string") walkAst(value, node);
      }
    };
    walkAst(ast, null);
  }

  // 2) index.html：注释与 script / style 之外的所有文本（含 title / aria-label 等属性）。
  const html = readFileSync(path.join(root, "index.html"), "utf8")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "");
  visit(html);

  // 3) CSS：去掉块注释后整文件扫（content 串里的字；目前没有，多收也无害）。
  const cssFiles = [];
  walk(path.join(root, "src/simulator"), cssFiles, (name) => name.endsWith(".css"));
  for (const file of cssFiles) visit(readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""));
};

export const collectWanted = (root) => {
  const wanted = new Set();
  eachRenderedText(root, (text) => {
    for (const ch of text.match(HAN) || []) wanted.add(ch.codePointAt(0));
  });

  // 常用全角标点与符号。
  for (const ch of PUNCT) wanted.add(ch.codePointAt(0));
  for (let cp = 0xff01; cp <= 0xff5e; cp += 1) wanted.add(cp); // 全角 ASCII
  for (let cp = 0x3000; cp <= 0x303f; cp += 1) wanted.add(cp); // CJK 符号与标点
  return wanted;
};

export const collectRendered = (root) => {
  const wanted = new Set();
  eachRenderedText(root, (text) => {
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp >= 0x20) wanted.add(cp);
    }
  });
  for (let cp = 0x20; cp <= 0x7e; cp += 1) wanted.add(cp); // 可打印 ASCII
  for (const ch of EXTRA) wanted.add(ch.codePointAt(0));
  return wanted;
};
