// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    解析文档 Front Matter、路径与 Markdown，生成导航和文章索引。
 *    本模块不依赖 Vite，可在 Node 测试与构建脚本中直接使用。
 */

import { Marked } from "marked";

export function parseFrontMatter(source) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { data: {}, body: source };
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    data[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return { data, body: match[2] };
}

export function slugify(text) {
  return text
    .replace(/<[^>]+>/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function parseArticlePath(path) {
  const normalized = path.replace(/^\.\//, "");
  const match = normalized.match(/^(zh|en)\/(\d{2})-([a-z0-9-]+)\/(\d{3})-([a-z0-9-]+)\.md$/);
  if (!match) throw new Error(`Invalid documentation path: ${path}`);
  const [, language, categoryOrder, categoryId, order, slug] = match;
  return {
    language,
    categoryOrder: Number(categoryOrder),
    categoryId: `${categoryOrder}-${categoryId}`,
    order: Number(order),
    slug,
  };
}

const requiredFields = ["category", "title", "h1", "group", "source", "sourceUrl"];

function uniqueHeadingId(anchor, seen) {
  if (!anchor) return "";
  const count = seen.get(anchor) || 0;
  seen.set(anchor, count + 1);
  return count === 0 ? anchor : `${anchor}-${count + 1}`;
}

export function createDocumentation(entries) {
  let headingIds = new Map();
  const markdown = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const inline = this.parser.parseInline(tokens);
        const match = inline.match(/^(.*?)\s*\{#([\w-]+)\}$/);
        const content = match ? match[1] : inline;
        const id = uniqueHeadingId(match ? match[2] : slugify(content), headingIds);
        return id ? `<h${depth} id="${id}">${content}</h${depth}>` : `<h${depth}>${content}</h${depth}>`;
      },
    },
  });

  const articles = entries.map(([path, source]) => {
    const route = parseArticlePath(path);
    const { data, body } = parseFrontMatter(source);
    for (const field of requiredFields) {
      if (!data[field]) throw new Error(`Missing "${field}" in ${path}`);
    }
    headingIds = new Map();
    return {
      ...data,
      ...route,
      body: markdown.parse(body),
    };
  }).sort((a, b) => a.categoryOrder - b.categoryOrder || a.order - b.order);

  const slugs = new Set();
  for (const article of articles) {
    const key = `${article.slug}:${article.language}`;
    if (slugs.has(key)) throw new Error(`Duplicate documentation slug: ${key}`);
    slugs.add(key);
  }

  const chineseArticles = articles.filter((article) => article.language === "zh");
  const navigationArticles = chineseArticles.length ? chineseArticles : articles;
  const order = [...new Set(navigationArticles.map((article) => article.slug))];

  const docs = Object.fromEntries(articles.map(({ slug, language, ...article }) => [`${slug}:${language}`, article]));

  const groups = [...new Set(navigationArticles.map((article) => article.categoryId))].map((categoryId) => ({
    title: navigationArticles.find((article) => article.categoryId === categoryId).group,
    category: categoryId,
    items: order.filter((slug) => navigationArticles.some((article) => article.slug === slug && article.categoryId === categoryId)),
  }));

  const sources = {};
  for (const article of articles) {
    sources[article.slug] ??= [article.source, article.sourceUrl];
  }

  const anchors = {};
  for (const article of articles) {
    for (const match of article.body.matchAll(/<h[1-6] id="([^"]+)"/g)) {
      anchors[match[1]] ??= article.slug;
    }
  }

  return { docs, order, groups, sources, anchors, articles };
}
