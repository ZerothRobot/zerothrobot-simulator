// 中英文覆盖检查。
//  1. src/simulator 里带汉字的字符串 / 模板片段都要包在 tr() 里（note 这类不上界面的工程记录，
//     用文件级 `// i18n-ignore-prop: note` 声明跳过；个别行用 `// i18n-ignore` 跳过）。
//  2. 字典（src/simulator/i18n/en.js）不漏键、值里不留汉字、占位符与键一致、没有死键。
//  3. index.html 的静态中文（文本节点 + title / aria-label / alt / placeholder）都有字典项。
//  4. Node 下默认中文，现有断言不用改。
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as acorn from "acorn";
import { EN } from "../src/simulator/i18n/en.js";
import { getLang, tr } from "../src/simulator/i18n.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = join(root, "src/simulator");
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const ATTRS = ["title", "aria-label", "alt", "placeholder"];
const placeholders = (text) => new Set([...text.matchAll(/\{(\d+)\}/g)].map((match) => match[1]));

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "i18n") continue;
      walk(full);
    } else if (/\.(m?js)$/.test(name) && name !== "i18n.js") {
      files.push(full);
    }
  }
};
walk(sourceRoot);

const usedKeys = new Map(); // 键 → 位置列表
const unwrapped = []; // 带汉字却没包 tr() 的位置
const importProblems = [];
const note = (key, where) => {
  if (!usedKeys.has(key)) usedKeys.set(key, []);
  usedKeys.get(key).push(where);
};

for (const file of files) {
  const rel = relative(root, file).replace(/\\/g, "/");
  const source = readFileSync(file, "utf8");
  const lines = source.split("\n");
  const ast = acorn.parse(source, { ecmaVersion: "latest", sourceType: "module", locations: true });
  // 文件级指令：`// i18n-ignore-prop: note, foo`
  const ignoreProps = new Set();
  for (const match of source.matchAll(/i18n-ignore-prop:\s*([\w, ]+)/g)) {
    match[1].split(",").map((name) => name.trim()).filter(Boolean).forEach((name) => ignoreProps.add(name));
  }
  const lineIgnored = (line) => (lines[line - 1] || "").includes("i18n-ignore");
  const propName = (parent) => (parent?.type === "Property" && !parent.computed ? parent.key.name ?? parent.key.value : undefined);

  // 数据键：`// i18n-data-keys: appearances.json title` 声明后，tr(非字面量) 才放行，
  // 并且那个 JSON 里该字段的每个值都要在字典里（数据不是源码，静态扫不到）。
  let dataKeys = false;
  for (const match of source.matchAll(/i18n-data-keys:\s*([\w./-]+)\s+(\w+)/g)) {
    dataKeys = true;
    const data = JSON.parse(readFileSync(join(sourceRoot, match[1]), "utf8"));
    const collect = (node, path) => {
      if (Array.isArray(node)) {
        node.forEach((item, index) => collect(item, `${path}[${index}]`));
        return;
      }
      if (!node || typeof node !== "object") return;
      for (const [key, value] of Object.entries(node)) {
        if (key === match[2] && typeof value === "string") note(value, `${match[1]}:${path}.${key}`);
        else collect(value, `${path}.${key}`);
      }
    };
    collect(data, "");
  }

  const visit = (node, parent) => {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === "tr") {
      const first = node.arguments[0];
      if (first?.type === "Literal" && typeof first.value === "string") {
        note(first.value, `${rel}:${node.loc.start.line}`);
      } else if (!dataKeys) {
        unwrapped.push(`${rel}:${node.loc.start.line}  tr() 的键必须是字符串字面量（数据键要先用 // i18n-data-keys 声明）`);
      }
    } else if (node.type === "Literal" && typeof node.value === "string" && CJK.test(node.value)) {
      const isKey = parent?.type === "CallExpression" && parent.callee?.type === "Identifier"
        && parent.callee.name === "tr" && parent.arguments[0] === node;
      if (!isKey && !ignoreProps.has(propName(parent)) && !lineIgnored(node.loc.start.line)) {
        unwrapped.push(`${rel}:${node.loc.start.line}  ${JSON.stringify(node.value).slice(0, 80)}`);
      }
    } else if (node.type === "TemplateLiteral") {
      const cjk = node.quasis.some((quasi) => CJK.test(quasi.value.cooked ?? quasi.value.raw));
      if (cjk && !ignoreProps.has(propName(parent)) && !lineIgnored(node.loc.start.line)) {
        unwrapped.push(`${rel}:${node.loc.start.line}  模板片段含汉字`);
      }
    }
    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "range") continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach((child) => visit(child, node));
      else if (value && typeof value.type === "string") visit(value, node);
    }
  };
  visit(ast, null);

  const imports = ast.body.filter((node) => node.type === "ImportDeclaration" && node.source.value.endsWith("i18n.js"));
  const usesTr = /\btr\(/.test(source);
  if (usesTr && imports.length !== 1) importProblems.push(`${rel}: tr() 的 import 有 ${imports.length} 条`);
  if (!usesTr && imports.length) importProblems.push(`${rel}: 导入了 i18n.js 却没用 tr()`);
}

// index.html：注释、script / style 之外的中文文本与属性。
const html = readFileSync(join(root, "index.html"), "utf8");
const stripped = html
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace(/<script\b[\s\S]*?<\/script>/gi, "")
  .replace(/<style\b[\s\S]*?<\/style>/gi, "");
const htmlKeys = new Map();
const addHtmlKey = (text, where) => {
  const core = text.trim();
  if (!core || !CJK.test(core)) return;
  if (!htmlKeys.has(core)) htmlKeys.set(core, []);
  htmlKeys.get(core).push(where);
};
for (const match of stripped.matchAll(/>([^<>]+)</g)) addHtmlKey(match[1], "text");
for (const match of stripped.matchAll(/\b(title|aria-label|alt|placeholder)="([^"]*)"/g)) addHtmlKey(match[2], match[1]);

test("源码里的中文界面字符串都包在 tr() 里", () => {
  assert.deepEqual(unwrapped, [], `这些位置带汉字却没包 tr()：\n${unwrapped.join("\n")}`);
  assert.deepEqual(importProblems, [], `tr 的 import 有问题：\n${importProblems.join("\n")}`);
});

test("字典不漏键、值里不留汉字、占位符与键一致", () => {
  const missing = [...usedKeys.keys()].filter((key) => !Object.hasOwn(EN, key));
  assert.deepEqual(missing, [], `字典缺这些键：\n${missing.join("\n")}`);
  const cjkValues = Object.entries(EN).filter(([, value]) => CJK.test(value)).map(([key]) => key);
  assert.deepEqual(cjkValues, [], `字典值里还有汉字：\n${cjkValues.join("\n")}`);
  const badPlaceholders = Object.entries(EN)
    .filter(([key, value]) => {
      const want = placeholders(key);
      const got = placeholders(value);
      return want.size !== got.size || [...want].some((index) => !got.has(index));
    })
    .map(([key]) => key);
  assert.deepEqual(badPlaceholders, [], `字典值的占位符和键对不上：\n${badPlaceholders.join("\n")}`);
});

test("index.html 的静态中文都有字典项", () => {
  const missing = [...htmlKeys.keys()].filter((key) => !Object.hasOwn(EN, key));
  assert.deepEqual(missing, [], `index.html 缺这些字典项：\n${missing.join("\n")}`);
});

test("字典没有死键", () => {
  const dead = Object.keys(EN).filter((key) => !usedKeys.has(key) && !htmlKeys.has(key));
  assert.deepEqual(dead, [], `字典里有没人用的键：\n${dead.join("\n")}`);
});

test("Node 下默认中文，tr() 原样返回并回填占位符", () => {
  assert.equal(getLang(), "zh");
  assert.equal(tr("复位"), "复位");
  assert.equal(tr("路程 {0} m", 1.5), "路程 1.5 m");
  assert.equal(tr("没有任何字典项的句子"), "没有任何字典项的句子");
});
