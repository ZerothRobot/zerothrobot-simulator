// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    文档页入口：解析语言与 hash 路由，生成侧栏、正文和本页目录。
 *    支持 #文章/标题 深链；文章切换由 hashchange 统一驱动，避免重复渲染。
 */

import "./style.css";
import "./docs.css";

import { anchors, docs, groups, order, sources } from "./docs/index.js";
import { readPreference, writePreference } from "./shared/storage.js";

const LANGUAGE_KEY = "origo-language";
const page = (path) => `${import.meta.env.BASE_URL}${path.replace(/^\/+/, "")}`;
const labels = {
  zh: { home: "首页", docs: "文档", onThisPage: "本页目录", source: "内容来源：", previous: "上一篇", next: "下一篇", group: "ORIGO / 文档", skip: "跳到文档正文", langLabel: "切换到英文", sidebarLabel: "文档分类导航", contentLabel: "文档正文", tocLabel: "本页目录" },
  en: { home: "Home", docs: "Docs", onThisPage: "ON THIS PAGE", source: "Source: ", previous: "Previous", next: "Next", group: "ORIGO / DOCS", skip: "Skip to documentation content", langLabel: "Switch to Chinese", sidebarLabel: "Documentation navigation", contentLabel: "Article content", tocLabel: "On this page" },
};

function initialLanguage() {
  const requested = new URLSearchParams(location.search).get("lang");
  if (requested === "zh" || requested === "en") return requested;
  return readPreference(LANGUAGE_KEY) === "en" ? "en" : "zh";
}

function resolveRoute(hash = location.hash) {
  const raw = decodeURIComponent(hash.replace(/^#/, ""));
  if (!raw) return { slug: order[0], anchor: "" };
  const [slug, ...rest] = raw.split("/");
  if (order.includes(slug)) return { slug, anchor: rest.join("/") };
  if (anchors[raw]) return { slug: anchors[raw], anchor: raw };
  return { slug: order[0], anchor: "" };
}

let language = initialLanguage();
writePreference(LANGUAGE_KEY, language);
let route = resolveRoute();
let current = route.slug;
const app = document.querySelector("#docs-app");

function articleDescription(item) {
  const text = new DOMParser()
    .parseFromString(item.body, "text/html")
    .querySelector("p")?.textContent?.trim() || "";
  return text.length > 150 ? `${text.slice(0, 150)}…` : text;
}

function updateMetadata(item) {
  const description = articleDescription(item);
  document.title = `${item.title} — Origo ${language === "zh" ? "文档" : "Docs"}`;
  document.querySelector("[data-docs-description]")?.setAttribute("content", description);
  document.querySelector("[data-docs-og-title]")?.setAttribute("content", `${item.title} — Origo`);
  document.querySelector("[data-docs-og-description]")?.setAttribute("content", description);
}

function syncLanguageParam() {
  const url = new URL(location.href);
  url.searchParams.set("lang", language);
  history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

function articleLink(slug) {
  return `#${slug}`;
}

function render() {
  const text = labels[language];
  const item = docs[`${current}:${language}`] || docs[`${current}:zh`] || docs[`${order[0]}:zh`];
  const index = order.indexOf(current);
  const previous = index > 0 ? docs[`${order[index - 1]}:${language}`] || docs[`${order[index - 1]}:zh`] : null;
  const next = index >= 0 && index < order.length - 1 ? docs[`${order[index + 1]}:${language}`] || docs[`${order[index + 1]}:zh`] : null;
  const source = sources[current];
  const toc = [...new DOMParser().parseFromString(item.body, "text/html").querySelectorAll("h2")]
    .map((heading) => `<a href="#${current}/${encodeURIComponent(heading.id)}">${heading.textContent}</a>`)
    .join("");

  document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
  updateMetadata(item);

  app.innerHTML = `
    <a class="skip-link" href="#docs-content">${text.skip}</a>
    <header class="docs-header">
      <a class="brand" href="${page("")}">Origo</a>
      <nav aria-label="${text.docs}">
        <a href="${page("")}">${text.home}</a>
        <a class="active" href="${page("docs.html")}?lang=${language}" aria-current="page">${text.docs}</a>
        <a href="${page("simulator/")}">Simulator</a>
        <button class="language-toggle" data-language-toggle type="button" aria-label="${text.langLabel}">${language === "zh" ? "EN" : "中文"}</button>
      </nav>
    </header>
    <main class="docs-layout">
      <aside class="docs-sidebar" tabindex="0" aria-label="${text.sidebarLabel}">
        <p class="docs-label">${text.group}</p>
        ${groups.map((group) => `<section><h2>${docs[`${group.items[0]}:${language}`]?.group || group.title}</h2>${group.items.map((key) => {
          const article = docs[`${key}:${language}`] || docs[`${key}:zh`];
          const active = key === current;
          return `<a class="${active ? "active" : ""}" href="${articleLink(key)}" ${active ? 'aria-current="page"' : ""}>${article.title}</a>`;
        }).join("")}</section>`).join("")}
      </aside>
      <article class="docs-content" id="docs-content" tabindex="0" aria-label="${text.contentLabel}">
        <p class="eyebrow">${item.category}</p>
        <h1>${item.h1}</h1>
        <div class="article-body">${item.body}</div>
        ${source ? `<p class="docs-source">${text.source}<a href="${source[1]}" target="_blank" rel="noreferrer">${source[0]} README.md ↗</a></p>` : ""}
        <div class="article-nav">
          ${previous ? `<a class="article-nav-previous" href="${articleLink(order[index - 1])}" aria-label="${text.previous}：${previous.title}"><span class="article-nav-direction">← ${text.previous}</span><span class="article-nav-title">${previous.title}</span></a>` : `<span class="article-nav-disabled">${text.previous}</span>`}
          ${next ? `<a class="article-nav-next" href="${articleLink(order[index + 1])}" aria-label="${text.next}：${next.title}"><span class="article-nav-direction">${text.next} →</span><span class="article-nav-title">${next.title}</span></a>` : `<span class="article-nav-disabled">${text.next}</span>`}
        </div>
      </article>
      <aside class="docs-toc" tabindex="0" aria-label="${text.tocLabel}"><p class="docs-label">${text.onThisPage}</p>${toc}</aside>
    </main>`;

  document.querySelector("[data-language-toggle]").addEventListener("click", () => {
    const scrollPosition = window.scrollY;
    const panelPositions = [".docs-sidebar", ".docs-content", ".docs-toc"].map((selector) => document.querySelector(selector)?.scrollTop || 0);
    language = language === "zh" ? "en" : "zh";
    writePreference(LANGUAGE_KEY, language);
    syncLanguageParam();
    render();
    [".docs-sidebar", ".docs-content", ".docs-toc"].forEach((selector, index) => {
      const panel = document.querySelector(selector);
      if (panel) panel.scrollTop = panelPositions[index];
    });
    window.scrollTo(0, scrollPosition);
  });
}

function scrollToAnchor(anchor) {
  if (!anchor) return;
  const target = document.getElementById(anchor);
  if (!target) return;
  target.scrollIntoView({ block: "start", behavior: "instant" });
}

window.addEventListener("hashchange", () => {
  const next = resolveRoute();
  if (next.slug !== current) {
    current = next.slug;
    render();
    document.querySelector(".docs-content")?.scrollTo(0, 0);
    document.querySelector(".docs-sidebar a.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    window.scrollTo(0, 0);
  }
  scrollToAnchor(next.anchor);
});

render();
scrollToAnchor(route.anchor);
