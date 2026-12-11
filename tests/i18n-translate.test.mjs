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
  assert.equal(translateCore("进球 3", true), "Goals 3");
  assert.equal(translateCore("球门 1/2", true), "Nets 1/2");
  assert.equal(translateCore("路程 12.3 m", true), "Dist 12.3 m");
  assert.equal(translateCore("任务 02 / 05", true), "Task 02 / 05");
  // 参数里夹着没翻译的中文（切换后新渲染的句子里，参数可能还是旧语言的常量）不影响其余部分。
  assert.equal(translateCore("已切换到「平地训练场」，碰撞同步完成。", true), EN["已切换到「{0}」，碰撞同步完成。"].replace("{0}", EN["平地训练场"] ?? "平地训练场"));
});

test("正向：参数本身是字典项时一并翻译", () => {
  // tr("画质已固定为「{0}」。", TIER_LABELS[tier]) 渲染成「画质已固定为「完整」。」，切换后参数还是旧语言。
  assert.equal(translateCore("画质已固定为「完整」。", true), EN["画质已固定为「{0}」。"].replace("{0}", EN["完整"]));
});

test("反向：译文回中文，重复的译文取先出现的那条", () => {
  assert.equal(translateCore("Reset", false), "复位");
  assert.equal(translateCore("Goals 3", false), "进球 3");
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
