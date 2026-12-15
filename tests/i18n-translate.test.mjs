// 语言切换的 DOM 翻译层：纯函数部分在这里验（整句、带参数的句子、反向、短词），DOM 集成在浏览器里看。
import assert from "node:assert/strict";
import test from "node:test";
import { EN } from "../src/simulator/i18n/en.js";
import { translateCore } from "../src/simulator/i18n.js";

test("正向：整句命中", () => {
  assert.equal(translateCore("复位", true), EN["复位"]);
  assert.equal(translateCore("物理引擎已就绪", true), "Physics engine ready");
  assert.equal(translateCore("没有任何字典项的句子", true), null);
});

test("正向：带参数的句子按模板对上，参数原样搬过去", () => {
  assert.equal(translateCore("进球 3/5", true), "Goals 3/5");
  assert.equal(translateCore("球门 1/2", true), "Nets 1/2");
  assert.equal(translateCore("21 自由度 · 0.87 m", true), "21 DOF · 0.87 m");
  assert.equal(translateCore("任务 02 / 05", true), "Task 02 / 05");
  // 参数里夹着没翻译的中文（切换后新渲染的句子里，参数可能还是旧语言的常量）不影响其余部分。
  assert.equal(translateCore("加载失败：内存不足", true), EN["加载失败：{0}"].replace("{0}", "内存不足"));
});

test("正向：参数本身是字典项时一并翻译", () => {
  // tr("声音：{0}", tr("开")) 渲染成「声音：开」，切换后参数还是旧语言。
  assert.equal(translateCore("声音：开", true), EN["声音：{0}"].replace("{0}", EN["开"]));
});

test("反向：译文回中文，重复的译文取先出现的那条", () => {
  assert.equal(translateCore("Reset", false), "复位");
  assert.equal(translateCore("Goals 3/5", false), "进球 3/5");
  assert.equal(translateCore("Nets 1/2", false), "球门 1/2");
  assert.equal(translateCore("Physics engine ready", false), "物理引擎已就绪");
  // "Contacts" 同时是「接触」与「接触点」的译文：反向表取先出现的那条。
  assert.equal(translateCore("Contacts", false), "接触");
  assert.equal(translateCore("Not a dictionary value", false), null);
});

test("带 HTML 标签的键：整段是键，拆出来的文本节点另有纯文本键", () => {
  // 「下一步 <span …>→</span>」整段是一条键（按钮 innerHTML 按 textContent 匹配后整段替换）；
  // 拆出来的文本节点「下一步 」另有纯文本键，文本层就能翻。
  assert.equal(translateCore("下一步 <span aria-hidden=\"true\">→</span>", true), "Next <span aria-hidden=\"true\">→</span>");
  assert.equal(translateCore("下一步", true), "Next");
});
