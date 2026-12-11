// 中英文切换。
// 中文是源语言：源码里的中文串原样保留，英文集中在 i18n/en.js（键就是中文原文）。
//   tr("已加载 {0} 个策略", n)  →  中文模式原样返回，英文模式查表并回填 {0}。
//
// 切换语言不整页重载（每次切换都重播启动屏太割裂）。界面是命令式逐块更新的，所以在 DOM 上加一层
// 翻译层兜住"已经渲染出来的文字"：
//   · 启动时把 index.html 的静态文本按原文查表（英文态）；
//   · 切换时整棵文档按新语言重译：正向（中文 → 英文）与反向（英文 → 中文）都做，带占位符的句子
//     （"进球 3" ↔ "Goals 3"）用模板正则对上，参数原样搬过去；
//   · 之后任何渲染函数新写进 DOM 的文字，由 MutationObserver 立刻按当前语言补译——模块顶层用 tr()
//     取过一次的常量（策略名、动作名、皮肤名…）不会在切换后漏成旧语言。
// 反向翻译优先按"这条节点当初是从哪句中文翻过来的"原样还原（译文重复时也不会串）；没有记录才查
// 反向表，并且不碰三个字符以内的短词，免得误伤界面里的英文单位（"h"、"on"）。
import { EN } from "./i18n/en.js";

const STORAGE_KEY = "zeroth-simulator-lang";
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const LATIN = /[A-Za-z]/;
// 会显示或被读屏念出来的属性；其余（meta description 之类）不动。
// data-label 是「更多」菜单里图标下方的短标签（CSS attr()），aria-valuetext 是滑杆的读屏读数。
const ATTRS = ["title", "aria-label", "alt", "placeholder", "data-label", "aria-valuetext"];
const browser = typeof document !== "undefined";
// Worker 里没有 document，但有 location / navigator：先按 navigator.language 取，主线程建好 worker 后
// 会发一条 { type: "lang" } 消息覆盖（worker 的 location 看不到页面 URL 的 ?lang=）。
const worker = !browser && typeof location !== "undefined" && typeof navigator !== "undefined";

const readStored = () => {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
};

// 优先级：URL 的 ?lang=（展会机器固定用）→ 上次的选择 → 浏览器语言。
const detect = () => {
  if (!browser && !worker) return "zh"; // Node（测试 / 打包脚本）里恒为中文，断言不用跟着改
  try {
    const fromUrl = new URLSearchParams(location.search).get("lang");
    if (fromUrl === "en" || fromUrl === "zh") return fromUrl;
  } catch {
    // location 不可用时按下面的顺序走。
  }
  const stored = readStored();
  if (stored === "en" || stored === "zh") return stored;
  const nav = typeof navigator === "undefined" ? "" : navigator.language || "";
  return /^zh\b/i.test(nav) ? "zh" : "en";
};

let lang = detect();

export const getLang = () => lang;
export const isEnglish = () => lang === "en";

// 切换按钮显示的是「对方语言」的名字，不走字典。
export const otherLangLabel = () => (lang === "en"
  ? { text: "中文", title: "切换到中文" }
  : { text: "EN", title: "Switch to English" });

export const tr = (zh, ...args) => {
  const toEnglish = lang === "en";
  const text = toEnglish && Object.hasOwn(EN, zh) ? EN[zh] : zh;
  if (!args.length) return text;
  return text.replace(/\{(\d+)\}/g, (match, index) => {
    const value = args[Number(index)];
    if (value === undefined) return match;
    const rendered = String(value);
    // 参数本身是字典项时一并翻译：模块顶层的常量（策略名、画质档位、奖牌名…）在切换语言后还是
    // 旧语言的字符串，直接塞进新语言的模板里会半中半英。
    return (typeof value === "string" ? exact(rendered, toEnglish) : null) ?? rendered;
  });
};

// ── 双向表 ────────────────────────────────────────────────────────────────
const KEYS = Object.keys(EN);
// 反向表：英文译文 → 中文原文。译文重复时（"Contacts" 同时是「接触」与「接触点」）取先出现的那条；
// 有记录的节点走下面的还原路径，不受这里的影响。
const REV = new Map();
for (const key of KEYS) if (!REV.has(EN[key])) REV.set(EN[key], key);

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// 把带 {0} 的模板编译成锚定正则，并记下每个捕获组是第几个参数。
function compileTemplate(template) {
  const groups = [];
  const firstPlaceholder = template.search(/\{/);
  let source = "";
  let cursor = 0;
  let literalLength = 0;
  for (const match of template.matchAll(/\{(\d+)\}/g)) {
    const literal = template.slice(cursor, match.index);
    source += escapeRegExp(literal);
    literalLength += literal.length;
    source += "(.+?)";
    groups.push(Number(match[1]));
    cursor = match.index + match[0].length;
  }
  const tail = template.slice(cursor);
  source += escapeRegExp(tail);
  literalLength += tail.length;
  return {
    regex: new RegExp(`^${source}$`),
    groups,
    literalLength,
    // 第一个占位符之前的字面量：先按它快速筛掉不可能命中的句子，再跑正则。
    prefix: firstPlaceholder === -1 ? template : template.slice(0, firstPlaceholder),
  };
}

// 带占位符的句子：渲染出来是"进球 3"这种填好参数的文本，字典里只有模板，所以两边各编译一份正则。
const PATTERNS = KEYS.filter((key) => key.includes("{"))
  .map((key) => ({ key, value: EN[key], zh: compileTemplate(key), en: compileTemplate(EN[key]) }))
  // 字面量越长越具体：先试「球门 {0}/{1}」，再试「球门 {0}」。
  .sort((a, b) => b.zh.literalLength - a.zh.literalLength);

const exact = (core, toEnglish) => (toEnglish
  ? (Object.hasOwn(EN, core) ? EN[core] : null)
  : (REV.get(core) ?? null));

const fillTemplate = (template, args, toEnglish) => template.replace(/\{(\d+)\}/g, (match, index) => {
  const value = args[Number(index)];
  // 参数本身常常是另一条字典项（tr(" · {0}牌", MEDAL_LABEL[medal])）：一并翻译。
  return exact(value, toEnglish) ?? value;
});

// 一句已经渲染出来的文本 → 另一种语言；字典里没有就返回 null。
// 导出只为测试（tests/i18n-translate.test.mjs）；界面上的调用都走 translateDom / setLang。
export function translateCore(core, toEnglish) {
  const hit = exact(core, toEnglish);
  if (hit !== null) return hit;
  for (const pattern of PATTERNS) {
    const side = toEnglish ? pattern.zh : pattern.en;
    if (side.prefix && !core.startsWith(side.prefix)) continue;
    const match = side.regex.exec(core);
    if (!match) continue;
    const args = [];
    side.groups.forEach((index, position) => { args[index] = match[position + 1]; });
    if (args.some((value) => value === undefined)) continue;
    return fillTemplate(toEnglish ? pattern.value : pattern.key, args, toEnglish);
  }
  return null;
}

// 带 HTML 标签的键只有一条（「下一步 <span …>→</span>」）：这类内容在 DOM 里是"文本 + 元素"混排，
// 逐个文本节点对不上键，改成按整元素的纯文本匹配、整段换 innerHTML。
const stripTags = (html) => html.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
const MIXED = KEYS.filter((key) => key.includes("<"));
const MIXED_ZH = new Map(MIXED.map((key) => [stripTags(key), key]));
const MIXED_EN = new Map(MIXED.map((key) => [stripTags(EN[key]), key]));

// 记录"这条节点是从哪句中文翻过来的"，反向时原样还原。
const ORIGIN = new WeakMap(); // 文本节点 / 元素 → Map(键 → 原文)
const originOf = (target, key) => ORIGIN.get(target)?.get(key);
const remember = (target, key, value) => {
  let record = ORIGIN.get(target);
  if (!record) ORIGIN.set(target, record = new Map());
  record.set(key, value);
};

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const DOCUMENT_NODE = 9;
const DOCUMENT_FRAGMENT_NODE = 11;

function translateText(node, toEnglish) {
  const parent = node.parentElement;
  if (!parent || parent.closest("script, style")) return;
  const text = node.nodeValue;
  const core = text.trim();
  if (!core) return;
  if (toEnglish) {
    if (!CJK.test(core)) return;
    const translated = translateCore(core, true);
    if (translated === null || translated === core) return;
    remember(node, "text", text);
    node.nodeValue = text.replace(core, () => translated);
    return;
  }
  if (!LATIN.test(core)) return;
  const origin = originOf(node, "text");
  if (origin !== undefined && translateCore(origin.trim(), true) === core) {
    if (node.nodeValue !== origin) node.nodeValue = origin;
    return;
  }
  if (core.length < 3) return;
  const translated = translateCore(core, false);
  if (translated === null || translated === core) return;
  node.nodeValue = text.replace(core, () => translated);
}

function translateAttributes(element, toEnglish) {
  for (const attr of ATTRS) {
    const value = element.getAttribute(attr);
    if (!value) continue;
    const core = value.trim();
    if (!core) continue;
    if (toEnglish) {
      if (!CJK.test(core)) continue;
      const translated = translateCore(core, true);
      if (translated === null || translated === core) continue;
      remember(element, attr, value);
      element.setAttribute(attr, value.replace(core, () => translated));
      continue;
    }
    if (!LATIN.test(core)) continue;
    const origin = originOf(element, attr);
    if (origin !== undefined && translateCore(origin.trim(), true) === core) {
      if (value !== origin) element.setAttribute(attr, origin);
      continue;
    }
    if (core.length < 3) continue;
    const translated = translateCore(core, false);
    if (translated === null || translated === core) continue;
    element.setAttribute(attr, value.replace(core, () => translated));
  }
}

function translateMixed(element, toEnglish) {
  if (!element.childElementCount) return;
  const core = element.textContent.replace(/\s+/g, " ").trim();
  if (!core) return;
  if (toEnglish) {
    const key = MIXED_ZH.get(core);
    if (!key) return;
    // 只换纯装饰性的内容：有按钮 / 链接 / 表单 / 带 id 的后代就不动，免得把事件挂载点换掉。
    if (element.querySelector("button, a, input, select, textarea, [id]")) return;
    remember(element, "html", element.innerHTML);
    element.innerHTML = EN[key];
    return;
  }
  const origin = originOf(element, "html");
  if (origin !== undefined && stripTags(origin) === core) {
    if (element.innerHTML !== origin) element.innerHTML = origin;
    return;
  }
  const key = MIXED_EN.get(core);
  if (!key) return;
  if (element.querySelector("button, a, input, select, textarea, [id]")) return;
  element.innerHTML = key;
}

function translateSubtree(root, toEnglish) {
  if (!root) return;
  if (root.nodeType === TEXT_NODE) {
    translateText(root, toEnglish);
    return;
  }
  if (root.nodeType !== ELEMENT_NODE && root.nodeType !== DOCUMENT_NODE && root.nodeType !== DOCUMENT_FRAGMENT_NODE) return;
  if (root.nodeType === ELEMENT_NODE) {
    translateAttributes(root, toEnglish);
    translateMixed(root, toEnglish);
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === TEXT_NODE) translateText(node, toEnglish);
    else {
      translateAttributes(node, toEnglish);
      translateMixed(node, toEnglish);
    }
  }
}

// 渲染函数写进 DOM 的文字按当前语言补译：切换之后新渲染的策略名、动作名、皮肤名…不会漏成旧语言。
let observer = null;
function observe() {
  if (observer || !browser) return;
  observer = new MutationObserver((records) => {
    const toEnglish = lang === "en";
    for (const record of records) {
      if (record.type === "characterData") {
        if (record.target.isConnected) translateText(record.target, toEnglish);
      } else if (record.type === "attributes") {
        translateAttributes(record.target, toEnglish);
      } else {
        for (const node of record.addedNodes) translateSubtree(node, toEnglish);
      }
    }
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRS,
  });
}

// index.html 里的静态文本没有 tr() 可包：启动时按原文查一次表（中文模式直接跳过），
// 并挂上 MutationObserver。要早于任何读 DOM 文本的代码：场景预设卡片的 textContent 会被读到。
export const translateDom = () => {
  if (!browser) return;
  translateSubtree(document, lang === "en");
  observe();
};

const listeners = new Set();

// 语言切换后要跟着重画、但不在 DOM 文本里的东西（切换按钮自己的标签、画布读数…）在这里登记。
export const onLangChange = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const setLang = (next) => {
  if (next !== "en" && next !== "zh") return;
  if (!browser || worker) { // Node / worker：没有存储也没有页面可重绘，只改本线程
    lang = next;
    return;
  }
  if (lang === next) return;
  lang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // 隐私模式写不进去：靠下面的 URL 参数，至少本次会话内有效。
  }
  // 只换地址栏、不重载：URL 的优先级最高，不带上就会在刷新后弹回原来的语言。
  const url = new URL(location.href);
  url.searchParams.set("lang", next);
  history.replaceState(null, "", url.toString());
  document.documentElement.lang = next === "en" ? "en" : "zh-CN";
  // 先让各模块重画（可能写进旧语言的常量），再整棵文档按新语言过一遍。
  for (const listener of listeners) listener(next);
  translateSubtree(document, next === "en");
};

if (browser) document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
