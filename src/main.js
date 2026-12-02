// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    首页入口：维护语言状态、渲染页面、绑定导航与三维查看器生命周期。
 *    切换语言时销毁旧的 WebGL 查看器，避免重复创建渲染上下文。
 */

import "./style.css";

import { homeCopy } from "./content/home.js";
import { renderPage } from "./home/page.js";
import { mountHeroViewer } from "./hero-viewer.js";
import { readPreference, writePreference } from "./shared/storage.js";

const LANGUAGE_KEY = "origo-language";
const app = document.querySelector("#app");
const description = document.querySelector('meta[name="description"]');
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let language = readPreference(LANGUAGE_KEY) === "en" ? "en" : "zh";
let viewerHandle = null;
let viewerToken = 0;
let revealObserver = null;
let scrollFrame = 0;

function currentMenuParts() {
  return {
    header: document.querySelector("[data-header]"),
    menu: document.querySelector("[data-menu-toggle]"),
    nav: document.querySelector("[data-mobile-nav]"),
  };
}

function setMenuOpen(open) {
  const { header, menu, nav } = currentMenuParts();
  if (!header || !menu || !nav) return;
  const wasOpen = header.classList.contains("menu-open");
  const copy = homeCopy[language];
  header.classList.toggle("menu-open", open);
  menu.setAttribute("aria-expanded", String(open));
  menu.setAttribute("aria-label", open ? copy.menuClose : copy.menuOpen);
  nav.inert = !open;
  if (wasOpen && !open && nav.contains(document.activeElement)) menu.focus();
}

function bindReveal() {
  revealObserver?.disconnect();
  revealObserver = null;
  const elements = document.querySelectorAll(".reveal");
  if (reducedMotion || !("IntersectionObserver" in window)) {
    elements.forEach((element) => element.classList.add("is-visible"));
    return;
  }
  revealObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add("is-visible");
      revealObserver.unobserve(entry.target);
    });
  }, { threshold: 0.12 });
  elements.forEach((element) => revealObserver.observe(element));
}

function bindInteractions() {
  const { menu, nav } = currentMenuParts();
  menu.addEventListener("click", () => setMenuOpen(!menu.closest("[data-header]").classList.contains("menu-open")));
  nav.querySelectorAll("a").forEach((link) => link.addEventListener("click", () => setMenuOpen(false)));
  document.querySelector("[data-language-toggle]").addEventListener("click", () => {
    const scrollPosition = window.scrollY;
    language = language === "zh" ? "en" : "zh";
    writePreference(LANGUAGE_KEY, language);
    render();
    window.scrollTo(0, scrollPosition);
  });
  bindReveal();
}

function mountViewer(container, token) {
  mountHeroViewer(container)
    .then((handle) => {
      if (token !== viewerToken) {
        handle.destroy();
        return;
      }
      viewerHandle = handle;
    })
    .catch((error) => {
      if (token !== viewerToken) return;
      container.classList.remove("is-loading");
      container.dataset.error = error.message || "模型加载失败";
    });
}

function render() {
  const copy = homeCopy[language];
  const token = ++viewerToken;
  viewerHandle?.destroy();
  viewerHandle = null;

  document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
  document.title = language === "zh" ? "Origo — 低成本全开源人形机器人" : "Origo — Low-cost open humanoid robot";
  if (description) description.content = copy.description;

  app.innerHTML = renderPage(copy, language);
  bindInteractions();
  document.querySelector("[data-header]")?.classList.toggle("scrolled", window.scrollY > 20);
  mountViewer(app.querySelector("[data-hero-viewer]"), token);
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setMenuOpen(false);
});

document.addEventListener("pointerdown", (event) => {
  const { header } = currentMenuParts();
  if (!header?.classList.contains("menu-open")) return;
  if (!header.contains(event.target)) setMenuOpen(false);
});

window.addEventListener("resize", () => {
  if (window.innerWidth > 800) setMenuOpen(false);
});

window.addEventListener("scroll", () => {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    document.querySelector("[data-header]")?.classList.toggle("scrolled", window.scrollY > 20);
  });
}, { passive: true });

render();
