// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    在 vite build 之后为每篇文档生成可被搜索引擎直接读取的静态 HTML。
 *    交互式文档页保留在 /docs.html；静态页使用同一份 Markdown 与样式。
 *
 * 用法：
 *    node scripts/prerender-docs.mjs
 *    SITE_URL=https://example.com node scripts/prerender-docs.mjs
 */

import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { createDocumentation } from "../src/docs/loader.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");
const docsRoot = join(root, "src/docs");
const base = `${(process.env.BASE_URL || "/").replace(/\/+$/, "")}/`;
const siteUrl = (process.env.SITE_URL || "").replace(/\/+$/, "");
const withBase = (path) => `${base}${path.replace(/^\/+/, "")}`;

const languages = {
  zh: { htmlLang: "zh-CN", home: "首页", docs: "文档", simulator: "Simulator", onThisPage: "本页目录", source: "内容来源：", previous: "上一篇", next: "下一篇", group: "ORIGO / 文档", skip: "跳到文档正文", langLabel: "切换到英文", other: "en", interactive: "交互式文档" },
  en: { htmlLang: "en", home: "Home", docs: "Docs", simulator: "Simulator", onThisPage: "ON THIS PAGE", source: "Source: ", previous: "Previous", next: "Next", group: "ORIGO / DOCS", skip: "Skip to documentation content", langLabel: "Switch to Chinese", other: "zh", interactive: "Interactive docs" },
};

async function readMarkdownFiles(directory) {
  const entries = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) entries.push(...await readMarkdownFiles(path));
    else if (entry.name.endsWith(".md")) {
      entries.push([relative(docsRoot, path).replaceAll("\\", "/"), await readFile(path, "utf8")]);
    }
  }
  return entries;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function stripHtml(value) {
  return value.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

function tocEntries(body) {
  return [...body.matchAll(/<h2 id="([^"]+)">([\s\S]*?)<\/h2>/g)].map((match) => ({
    id: match[1],
    text: stripHtml(match[2]),
  }));
}

async function findStyles() {
  const assets = join(dist, "assets");
  const files = (await readdir(assets))
    .filter((file) => file.endsWith(".css") && !file.startsWith("simulator-"))
    .sort((a, b) => (a.startsWith("docs-") ? 1 : 0) - (b.startsWith("docs-") ? 1 : 0));
  if (!files.some((file) => file.startsWith("docs-"))) throw new Error("Missing docs CSS in dist/assets");
  return files.map((file) => withBase(`assets/${file}`));
}

function articlePath(language, slug) {
  return withBase(`docs/${language}/${slug}/`);
}

function sidebarItem(language, slug, title, current) {
  const active = slug === current;
  return `<a class="${active ? "active" : ""}" href="${articlePath(language, slug)}" ${active ? 'aria-current="page"' : ""}>${escapeHtml(title)}</a>`;
}

function pageHtml({ language, item, slug, previous, next, source, groups, docs, order, styles }) {
  const text = languages[language];
  const otherLanguage = text.other;
  const relativePath = `docs/${language}/${slug}/`;
  const canonical = siteUrl ? `${siteUrl}${withBase(relativePath)}` : withBase(relativePath);
  const plainBody = stripHtml(item.body);
  const plainDescription = plainBody.length > 150 ? `${plainBody.slice(0, 150)}…` : plainBody;
  const description = escapeHtml(plainDescription);
  const toc = tocEntries(item.body);
  const sidebar = groups.map((group) => {
    const title = docs[`${group.items[0]}:${language}`]?.group || group.title;
    return `<section><h2>${escapeHtml(title)}</h2>${group.items.map((key) => sidebarItem(language, key, (docs[`${key}:${language}`] || docs[`${key}:zh`]).title, slug)).join("")}</section>`;
  }).join("");

  return `<!doctype html>
<html lang="${text.htmlLang}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#080908" />
    <meta name="color-scheme" content="dark light" />
    <meta name="description" content="${description}" />
    <meta name="robots" content="index, follow" />
    <link rel="icon" href="${withBase("favicon.svg")}" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="${withBase("brand/apple-touch-icon.png")}" />
    <link rel="canonical" href="${canonical}" />
    <link rel="alternate" hreflang="zh-CN" href="${articlePath("zh", slug)}" />
    <link rel="alternate" hreflang="en" href="${articlePath("en", slug)}" />
    <link rel="alternate" hreflang="x-default" href="${articlePath("zh", slug)}" />
    <meta property="og:type" content="article" />
    <meta property="og:site_name" content="Origo" />
    <meta property="og:url" content="${canonical}" />
    <meta property="og:title" content="${escapeHtml(item.title)} — Origo" />
    <meta property="og:description" content="${description}" />
    <meta property="og:image" content="${withBase("brand/origo-og.png")}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:locale" content="${language === "zh" ? "zh_CN" : "en_US"}" />
    <meta name="twitter:card" content="summary_large_image" />
    <title>${escapeHtml(item.title)} — Origo ${language === "zh" ? "文档" : "Docs"}</title>
    ${styles.map((href) => `<link rel="stylesheet" href="${href}" />`).join("\n    ")}
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "TechArticle",
        "headline": ${JSON.stringify(item.title)},
        "description": ${JSON.stringify(plainDescription)},
        "inLanguage": "${text.htmlLang}",
        "isPartOf": { "@type": "WebSite", "name": "Origo" }
      }
    </script>
  </head>
  <body class="docs-body">
    <a class="skip-link" href="#docs-content">${text.skip}</a>
    <header class="docs-header">
      <a class="brand" href="${withBase("")}">Origo</a>
      <nav aria-label="${text.docs}">
        <a href="${withBase("")}">${text.home}</a>
        <a class="active" href="${withBase(`docs/${language}/overview/`)}" aria-current="page">${text.docs}</a>
        <a href="${withBase("simulator/")}">${text.simulator}</a>
        <a class="language-toggle" href="${articlePath(otherLanguage, slug)}" aria-label="${text.langLabel}">${language === "zh" ? "EN" : "中文"}</a>
        <a class="docs-interactive" href="${withBase("docs.html")}?lang=${language}#${slug}">${text.interactive} ↗</a>
      </nav>
    </header>
    <main class="docs-layout">
      <aside class="docs-sidebar">
        <p class="docs-label">${text.group}</p>
        ${sidebar}
      </aside>
      <article class="docs-content" id="docs-content">
        <p class="eyebrow">${escapeHtml(item.category)}</p>
        <h1>${escapeHtml(item.h1)}</h1>
        <div class="article-body">${item.body}</div>
        ${source ? `<p class="docs-source">${text.source}<a href="${source[1]}" target="_blank" rel="noreferrer">${escapeHtml(source[0])} README.md ↗</a></p>` : ""}
        <div class="article-nav">
          ${previous ? `<a class="article-nav-previous" href="${articlePath(language, previous.slug)}" aria-label="${text.previous}：${escapeHtml(previous.title)}"><span class="article-nav-direction">← ${text.previous}</span><span class="article-nav-title">${escapeHtml(previous.title)}</span></a>` : `<span class="article-nav-disabled">${text.previous}</span>`}
          ${next ? `<a class="article-nav-next" href="${articlePath(language, next.slug)}" aria-label="${text.next}：${escapeHtml(next.title)}"><span class="article-nav-direction">${text.next} →</span><span class="article-nav-title">${escapeHtml(next.title)}</span></a>` : `<span class="article-nav-disabled">${text.next}</span>`}
        </div>
      </article>
      <aside class="docs-toc"><p class="docs-label">${text.onThisPage}</p>${toc.map((heading) => `<a href="#${encodeURIComponent(heading.id)}">${escapeHtml(heading.text)}</a>`).join("")}</aside>
    </main>
    <script>
      try { localStorage.setItem("origo-language", "${language}"); } catch (error) {}
    </script>
  </body>
</html>`;
}

function redirectHtml(target) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="refresh" content="0; url=${target}" />
    <meta name="robots" content="noindex" />
    <title>正在前往 Origo 文档</title>
  </head>
  <body><p>正在前往 <a href="${target}">Origo 文档</a>…</p></body>
</html>`;
}

async function main() {
  const entries = await readMarkdownFiles(docsRoot);
  const { docs, groups, order, sources } = createDocumentation(entries);
  const styles = await findStyles();
  let pages = 0;

  for (const language of Object.keys(languages)) {
    for (const [index, slug] of order.entries()) {
      const item = docs[`${slug}:${language}`] || docs[`${slug}:zh`];
      if (!item) continue;
      const previous = index > 0 ? { slug: order[index - 1], title: (docs[`${order[index - 1]}:${language}`] || docs[`${order[index - 1]}:zh`]).title } : null;
      const next = index < order.length - 1 ? { slug: order[index + 1], title: (docs[`${order[index + 1]}:${language}`] || docs[`${order[index + 1]}:zh`]).title } : null;
      const target = join(dist, "docs", language, slug, "index.html");
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, pageHtml({ language, item, slug, previous, next, source: sources[slug], groups, docs, order, styles }));
      pages += 1;
    }
    const first = order[0];
    const target = join(dist, "docs", language, "index.html");
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, redirectHtml(articlePath(language, first)));
  }

  await mkdir(join(dist, "docs"), { recursive: true });
  await writeFile(join(dist, "docs/index.html"), redirectHtml(articlePath("zh", order[0])));

  await writeFile(join(dist, "robots.txt"), `User-agent: *\nAllow: /\nDisallow: ${withBase("docs.html")}\nDisallow: ${withBase("playground/")}\n${siteUrl ? `Sitemap: ${siteUrl}${withBase("sitemap.xml")}\n` : ""}`);

  if (siteUrl) {
    const urls = [withBase(""), withBase("simulator/"), ...Object.keys(languages).flatMap((language) => order.map((slug) => articlePath(language, slug)))];
    const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((url) => `  <url><loc>${siteUrl}${url}</loc></url>`).join("\n")}\n</urlset>\n`;
    await writeFile(join(dist, "sitemap.xml"), sitemap);
    console.log(`[docs] sitemap generated for ${siteUrl}`);
  }

  console.log(`[docs] ${pages} static page(s) generated.`);
}

await main();
