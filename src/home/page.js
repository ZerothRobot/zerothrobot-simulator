// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    生成首页 HTML。模板只负责结构，文案由 content/home.js 提供。
 *    文档入口携带当前语言参数，保证从首页进入文档页时语言一致。
 */

const page = (path) => `${import.meta.env.BASE_URL}${path.replace(/^\/+/, "")}`;

export function renderPage(copy, language) {
  // 生产环境直接链接静态文档页，便于爬虫发现；开发环境使用交互式文档页。
  const docs = (slug = "overview") => import.meta.env.DEV
    ? `${page("docs.html")}?lang=${language}#${slug}`
    : page(`docs/${language}/${slug}/`);
  const simulator = page("simulator/");
  const sections = ["architecture", "workflow"].map((id) => copy[`${id}Kicker`].split(" / ")[1]);

  return `
    <a class="skip-link" href="#main-content">${copy.skip}</a>
    <header class="site-header" data-header>
      <a class="brand" href="#main-content" aria-label="Origo"><span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span><span>Origo</span></a>
      <nav class="desktop-nav" aria-label="${copy.navLabel}">
        <a class="active" href="#main-content" aria-current="page">${copy.home}</a>
        <a href="#architecture">${sections[0]}</a>
        <a href="#workflow">${sections[1]}</a>
        <a href="${docs()}">${copy.docs}</a>
        <a href="${simulator}">${copy.simulator}</a>
      </nav>
      <div class="header-actions">
        <a class="header-link" href="https://github.com/origo-robotics" rel="noreferrer">${copy.github} ↗</a>
        <button class="language-toggle" type="button" data-language-toggle aria-label="${copy.langLabel}">${copy.lang}</button>
        <button class="menu-toggle" type="button" aria-label="${copy.menuOpen}" aria-expanded="false" aria-controls="mobile-navigation" data-menu-toggle><span></span><span></span></button>
      </div>
      <nav class="mobile-nav" id="mobile-navigation" aria-label="${copy.navLabel}" data-mobile-nav inert>
        <a href="#main-content">${copy.home}</a>
        <a href="#architecture">${sections[0]}</a>
        <a href="#workflow">${sections[1]}</a>
        <a href="${docs()}">${copy.docs}</a>
        <a href="${simulator}">${copy.simulator}</a>
      </nav>
    </header>
    <main id="main-content" tabindex="-1">
      <section class="hero section-dark">
        <div class="hero-grid" aria-hidden="true"></div>
        <div class="hero-content reveal">
          <p class="eyebrow">${copy.heroKicker}</p>
          <h1><span class="hero-title-line">${copy.heroTitle}</span><br /><em>${copy.heroAccent}</em></h1>
          <p class="hero-description">${copy.heroCopy}</p>
          <div class="hero-actions"><a class="button button-accent" href="${docs()}">${copy.readDocs} ↗</a><a class="text-link" href="${simulator}">${copy.trySimulator} ↗</a></div>
        </div>
        <div class="robot-halo" aria-hidden="true"></div>
        <div class="hero-viewer hero-viewer-full" data-hero-viewer role="group" tabindex="0" aria-label="${copy.viewerLabel}" aria-describedby="hero-viewer-hint"></div>
        <p class="visually-hidden" id="hero-viewer-hint">${copy.viewerHint}</p>
        <div class="hero-stamp"><strong>21</strong><small>${copy.dof}</small></div>
      </section>
      <section class="stats section-dark" aria-label="${copy.statsLabel}">
        <div><strong>21</strong><span>${copy.dof}</span></div><div><strong>FDM</strong><span>${copy.hardware}</span></div><div><strong>¥6.5–7k</strong><span>${copy.cost}</span></div><div><strong>100%</strong><span>${copy.open}</span></div>
      </section>
      <section class="architecture section-dark" id="architecture">
        <div class="section-intro reveal"><p class="eyebrow">${copy.architectureKicker}</p><h2>${copy.architectureTitle}<br /><span>${copy.architectureAccent}</span></h2><p>${copy.architectureCopy}</p></div>
        <div class="feature-grid">
          <article class="feature-card reveal"><span class="feature-number">01</span><div class="feature-icon">◌</div><h3>${copy.hardware}</h3><p>${copy.hardwareCopy}</p></article>
          <article class="feature-card reveal"><span class="feature-number">02</span><div class="feature-icon">&lt;/&gt;</div><h3>${copy.software}</h3><p>${copy.softwareCopy}</p></article>
          <article class="feature-card reveal"><span class="feature-number">03</span><div class="feature-icon">✦</div><h3>${copy.community}</h3><p>${copy.communityCopy}</p></article>
        </div>
      </section>
      <section class="workflow section-light section-surface" id="workflow">
        <div class="workflow-copy reveal"><p class="eyebrow">${copy.workflowKicker}</p><h2>${copy.workflowTitle}<br /><em>${copy.workflowAccent}</em></h2><p>${copy.workflowCopy}</p><a class="text-link text-link-dark" href="${docs("architecture")}">${copy.readDocs} ↗</a></div>
        <div class="workflow-steps">
          <article class="workflow-step reveal"><span>01</span><h3>${copy.print}</h3><p>${copy.printCopy}</p></article>
          <article class="workflow-step reveal"><span>02</span><h3>${copy.describe}</h3><p>${copy.describeCopy}</p></article>
          <article class="workflow-step reveal"><span>03</span><h3>${copy.train}</h3><p>${copy.trainCopy}</p></article>
          <article class="workflow-step reveal"><span>04</span><h3>${copy.deploy}</h3><p>${copy.deployCopy}</p></article>
        </div>
      </section>
      <section class="ecosystem section-light section-surface">
        <div class="section-intro reveal"><p class="eyebrow">${copy.mapKicker}</p><h2>${copy.mapTitle}<br /><span>${copy.mapAccent}</span></h2><p>${copy.mapCopy}</p></div>
        <div class="repo-list">
          <a class="repo-item reveal" href="${docs("description")}"><span>01</span><strong>origo-description</strong><small>${copy.software} ↗</small></a>
          <a class="repo-item reveal" href="${docs("retarget")}"><span>02</span><strong>origo-retarget</strong><small>${copy.describe} ↗</small></a>
          <a class="repo-item reveal" href="${docs("training")}"><span>03</span><strong>origo-rl-mjlab / isaaclab</strong><small>${copy.train} ↗</small></a>
          <a class="repo-item reveal" href="${docs("hardware")}"><span>04</span><strong>origo-hardware</strong><small>${copy.hardware} ↗</small></a>
        </div>
      </section>
      <section class="docs-cta section-light section-surface">
        <div class="docs-cta-inner reveal"><p class="eyebrow">${copy.docsKicker}</p><h2>${copy.docsTitle}<br /><em>${copy.docsAccent}</em></h2><p>${copy.docsCopy}</p><div class="hero-actions"><a class="button button-dark" href="${docs()}">${copy.docs} ↗</a><a class="text-link text-link-dark" href="${simulator}">${copy.simulator} ↗</a></div></div>
        <div class="docs-cta-mark" aria-hidden="true">ORIGO<br /><span>OPEN<br />ROBOT</span></div>
      </section>
    </main>
    <footer class="footer section-dark">
      <a class="brand" href="#main-content"><span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span><span>Origo</span></a>
      <p>${copy.footer}</p>
      <div class="footer-links"><a href="${docs()}">${copy.docs}</a><a href="${simulator}">${copy.simulator}</a><a href="https://github.com/origo-robotics" rel="noreferrer">${copy.github}</a></div>
      <small>Apache-2.0 · 2026</small>
    </footer>`;
}
