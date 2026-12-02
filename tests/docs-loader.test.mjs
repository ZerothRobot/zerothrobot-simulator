// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    校验文档 Front Matter、路径解析、排序、锚点去重与字段校验。
 */

import assert from "node:assert/strict";
import test from "node:test";
import { glob, readFile } from "node:fs/promises";

import { createDocumentation, parseArticlePath, parseFrontMatter, slugify } from "../src/docs/loader.js";

function article({ category = "项目概览", title = "标题", h1 = "一级标题", group = "开始使用", body = "正文", order = 1 } = {}) {
  return `---\ncategory: ${category}\ntitle: ${title}\nh1: ${h1}\ngroup: ${group}\norder: ${order}\nsource: origo\nsourceUrl: https://github.com/ZerothRobot/origo\n---\n\n${body}\n`;
}

test("parseFrontMatter 解析字段与正文", () => {
  const { data, body } = parseFrontMatter(article({ body: "第一段" }));
  assert.equal(data.category, "项目概览");
  assert.equal(data.source, "origo");
  assert.match(body, /第一段/);
});

test("parseFrontMatter 在没有 frontmatter 时返回原文", () => {
  const { data, body } = parseFrontMatter("# 标题");
  assert.deepEqual(data, {});
  assert.equal(body, "# 标题");
});

test("parseArticlePath 解析语言、分类、序号与 slug", () => {
  assert.deepEqual(parseArticlePath("./zh/01-getting-started/001-overview.md"), {
    language: "zh",
    categoryOrder: 1,
    categoryId: "01-getting-started",
    order: 1,
    slug: "overview",
  });
  assert.throws(() => parseArticlePath("zh/overview.md"), /Invalid documentation path/);
  assert.throws(() => parseArticlePath("./fr/01-a/001-b.md"), /Invalid documentation path/);
});

test("createDocumentation 按分类和文章序号排序", () => {
  const { docs, order, groups } = createDocumentation([
    ["./zh/02-robot/001-description.md", article({ title: "描述", group: "机器人与数据" })],
    ["./zh/01-start/002-architecture.md", article({ title: "架构", order: 2 })],
    ["./zh/01-start/001-overview.md", article({ title: "概览" })],
  ]);
  assert.deepEqual(order, ["overview", "architecture", "description"]);
  assert.equal(docs["overview:zh"].title, "概览");
  assert.deepEqual(groups.map((group) => group.title), ["开始使用", "机器人与数据"]);
  assert.deepEqual(groups[0].items, ["overview", "architecture"]);
});

test("createDocumentation 为中英文使用相同 slug 建立索引", () => {
  const { docs, order } = createDocumentation([
    ["./zh/01-start/001-overview.md", article({ title: "概览" })],
    ["./en/01-start/001-overview.md", article({ title: "Overview" })],
  ]);
  assert.deepEqual(order, ["overview"]);
  assert.equal(docs["overview:zh"].title, "概览");
  assert.equal(docs["overview:en"].title, "Overview");
});

test("重复标题生成唯一 id，显式锚点保留", () => {
  const { docs, anchors } = createDocumentation([
    ["./zh/01-start/001-overview.md", article({ body: "## 能力 {#cap}\n\n## 能力 {#cap}\n\n## 自动锚点" })],
  ]);
  assert.match(docs["overview:zh"].body, /id="cap"/);
  assert.match(docs["overview:zh"].body, /id="cap-2"/);
  assert.match(docs["overview:zh"].body, /id="自动锚点"/);
  assert.equal(anchors.cap, "overview");
  assert.equal(anchors["自动锚点"], "overview");
});

test("slugify 保留中文并压缩空白", () => {
  assert.equal(slugify("运行 示例"), "运行-示例");
  assert.equal(slugify("Hello, World!"), "hello-world");
});

test("缺少必填字段时抛出带路径的错误", () => {
  const source = "---\ncategory: 项目概览\ntitle: 标题\n---\n\n正文\n";
  assert.throws(
    () => createDocumentation([["./zh/01-start/001-overview.md", source]]),
    /Missing "h1" in \.\/zh\/01-start\/001-overview\.md/,
  );
});

test("同一语言下重复 slug 时抛出错误", () => {
  assert.throws(
    () => createDocumentation([
      ["./zh/01-start/001-overview.md", article()],
      ["./zh/02-other/001-overview.md", article()],
    ]),
    /Duplicate documentation slug/,
  );
});

test("文档文章均包含参考文献章节", async () => {
  const paths = await Array.fromAsync(glob("src/docs/**/*.md"));
  assert.ok(paths.length > 0);
  for (const path of paths) {
    const source = await readFile(path, "utf8");
    assert.match(source, /^## (参考文献|References) \{#[^}]+\}/m, path);
  }
});
