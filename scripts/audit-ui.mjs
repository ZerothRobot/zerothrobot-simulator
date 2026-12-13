import { mkdir, writeFile } from "node:fs/promises";

const ORIGIN = process.env.AUDIT_URL || "http://127.0.0.1:5173/";
const CDP = process.env.AUDIT_CDP || "http://127.0.0.1:9222";
const OUT = new URL(process.env.AUDIT_OUT || "../.screenshots/ui-audit-minimal/", import.meta.url);
await mkdir(OUT, { recursive: true });

// 常见 CSS 视口，而非物理像素；触屏配置会同时改变 pointer / 双摇杆布局。
const profiles = [
  ["desktop-1024", 1024, 768, false],
  ["desktop-720", 1280, 720, false],
  ["desktop-1366", 1366, 768, false],
  ["desktop-1440", 1440, 900, false],
  ["desktop-1600", 1600, 900, false],
  ["desktop-fhd", 1920, 1080, false],
  ["desktop-qhd", 2560, 1440, false],
  ["ultrawide-3440", 3440, 1440, false],
  ["ultrawide-feedback", 3840, 1822, false],
  ["desktop-4k", 3840, 2160, false],
  ["tablet-768", 768, 1024, true],
  ["tablet-810", 810, 1080, true],
  ["tablet-820", 820, 1180, true],
  ["tablet-1024p", 1024, 1366, true],
  ["tablet-1024l", 1024, 768, true],
  ["tablet-1366l", 1366, 1024, true],
  ["phone-320", 320, 568, true],
  ["phone-360", 360, 800, true],
  ["phone-375s", 375, 667, true],
  ["phone-375x", 375, 812, true],
  ["phone-390", 390, 844, true],
  ["phone-393", 393, 873, true],
  ["phone-412", 412, 915, true],
  ["phone-414", 414, 896, true],
  ["phone-430", 430, 932, true],
  ["landscape-568", 568, 320, true],
  ["landscape-667", 667, 375, true],
  ["landscape-736", 736, 414, true],
  ["landscape-812", 812, 375, true],
  ["landscape-844", 844, 390, true],
  ["landscape-896", 896, 414, true],
  ["landscape-915", 915, 412, true],
  ["landscape-932", 932, 430, true],
].map(([name, width, height, mobile]) => ({ name, width, height, mobile }));
const requestedProfiles = new Set((process.env.AUDIT_PROFILES || "").split(",").filter(Boolean));
const selectedProfiles = requestedProfiles.size ? profiles.filter((profile) => requestedProfiles.has(profile.name)) : profiles;
const captureProfiles = new Set(["desktop-720", "desktop-fhd", "ultrawide-feedback", "tablet-768", "phone-320", "phone-390", "landscape-568", "landscape-844"]);
const libraries = ["appearance", "scene", "control", "telemetry"];
const pages = ["selectors", ...libraries, "more", "manual"];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const target = await (await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let nextId = 0;
const pending = new Map();
let runtimeErrors = [];
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.method === "Runtime.exceptionThrown") runtimeErrors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || "exception");
  if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") runtimeErrors.push((message.params.args || []).map((arg) => arg.value || arg.description).join(" "));
  if (!message.id) return;
  const handler = pending.get(message.id);
  pending.delete(message.id);
  if (!handler) return;
  if (message.error) handler.reject(new Error(`${message.error.code}: ${message.error.message}`));
  else handler.resolve(message.result);
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  const timer = setTimeout(() => {
    pending.delete(id);
    reject(new Error(`${method}: CDP response timed out`));
  }, 45000);
  pending.set(id, {
    resolve: (value) => { clearTimeout(timer); resolve(value); },
    reject: (error) => { clearTimeout(timer); reject(error); },
  });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
};
await send("Page.enable");
await send("Runtime.enable");

async function closeOverlays(compact) {
  await evaluate(`(() => {
    const dialog = document.querySelector("dialog[open]");
    if (dialog) dialog.close();
    document.querySelector("#scene.onboarding-open .guide-close")?.click();
    const more = document.querySelector("#moreButton");
    if (more?.getAttribute("aria-expanded") === "true") more.click();
    if (${compact}) {
      if (!document.querySelector("#setupDrawer")?.hidden) document.querySelector("#sheetClose")?.click();
    } else if (!document.querySelector("#dock")?.classList.contains("collapsed")) {
      document.querySelector("#panelToggle")?.click();
    }
  })()`);
}
async function openPage(page, compact) {
  await closeOverlays(compact);
  if (libraries.includes(page)) {
    await evaluate(`document.querySelector("${compact ? "#setupTabs" : "#panelTabs"} [data-lib='${page}']").click()`);
  } else if (page === "more") {
    await evaluate(`document.querySelector("#moreButton").click()`);
  } else if (page === "manual") {
    await evaluate(`document.querySelector("#topManual").click()`);
  }
  // 等抽屉 / 菜单动画结束再测量，避免把 transform 过渡帧当成溢出。
  await evaluate(`Promise.all([...document.querySelectorAll("#setupDrawer, #moreMenu, .onboarding")].flatMap((node) => node.getAnimations().map((animation) => animation.finished.catch(() => {}))))`);
  await sleep(60);
}

const report = [];
for (const profile of selectedProfiles) {
  const deviceScaleFactor = ["desktop-fhd", "phone-390", "landscape-844"].includes(profile.name) ? 2 : 1;
  await send("Emulation.setDeviceMetricsOverride", { width: profile.width, height: profile.height, deviceScaleFactor, mobile: profile.mobile });
  await send("Emulation.setTouchEmulationEnabled", { enabled: profile.mobile, maxTouchPoints: profile.mobile ? 5 : 1 });
  // 全页面组件审计固定使用 Roborigo（唯一有外观皮肤的机型）；M1/M3 的入口与材质由 capture-product-appearance.mjs 专项检查。
  await send("Page.navigate", { url: new URL("?robot=origo", ORIGIN).href });
  await sleep(250);
  await evaluate(`localStorage.setItem("zeroth-simulator-onboarding-v5", "done")`);
  const started = Date.now();
  let ready = false;
  while (Date.now() - started < 60000) {
    ready = await evaluate(`Boolean(document.querySelector("#bootScreen")?.classList.contains("reveal") && !document.querySelector("#start")?.disabled)`).catch(() => false);
    if (ready) break;
    await sleep(250);
  }
  if (!ready) throw new Error(`${profile.name}: simulator did not become ready`);
  const compact = await evaluate(`matchMedia("(max-width: 979px)").matches`);

  for (const theme of ["light", "dark"]) {
    if (await evaluate(`document.documentElement.dataset.theme`) !== theme) {
      await evaluate(`document.querySelector("#hudTheme").click()`);
      await sleep(120);
    }
    if (await evaluate(`document.documentElement.dataset.theme`) !== theme) throw new Error(`${profile.name}: theme toggle failed`);
    for (const page of pages) {
      await openPage(page, compact);
      const selectionState = ["scene", "appearance", "control", "telemetry"].includes(page) ? await evaluate(`(() => ({
        selected: document.querySelector("${compact ? "#setupTabs" : "#panelTabs"} .on")?.dataset.lib,
        aria: document.querySelector("${compact ? "#setupTabs [aria-expanded=true]" : "#panelTabs [aria-selected=true]"}")?.dataset.lib,
        visible: ${compact} ? (document.querySelector("#sheetBody #lib${page[0].toUpperCase() + page.slice(1)}")?.hidden === false ? "${page}" : null) : ["scene", "appearance", "control", "telemetry"].find((key) => !document.querySelector("#lib" + key[0].toUpperCase() + key.slice(1))?.hidden)
      }))()`) : null;
      const selectionFailed = selectionState && (selectionState.selected !== page || selectionState.visible !== page || (!compact && selectionState.aria !== page));
      const audit = await evaluate(`(() => {
        const visible = (node) => {
          if (!node || node.hidden || node.closest("[hidden]")) return false;
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          const cssVisible = !node.checkVisibility || node.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
          return cssVisible && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const rect = (node) => {
          const r = node.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const regions = ["#robotRail", "#dock", "#setupDrawer", "#setupTabs", "#transport", ".hud-tl", "#moreMenu", "dialog[open]", ".onboarding"]
          .map((selector) => document.querySelector(selector)).filter(visible).map((node) => ({ name: node.id || node.className, ...rect(node) }));
        const outside = regions.filter((r) => r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1);
        const overlaps = [];
        for (let i = 0; i < regions.length; i++) for (let j = i + 1; j < regions.length; j++) {
          const a = regions[i], b = regions[j];
          const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (width > 4 && height > 4 && !("${page}" === "more" && (a.name === "moreMenu" || b.name === "moreMenu")) && !("${page}" === "manual" && (a.name.includes("DIALOG") || b.name.includes("DIALOG") || a.name.includes("onboarding") || b.name.includes("onboarding")))) overlaps.push([a.name, b.name, Math.round(width), Math.round(height)]);
        }
        const scope = "${page}" === "manual" ? document.querySelector("dialog[open], .onboarding") : "${page}" === "more" ? document.querySelector("#moreMenu") : ["appearance", "scene", "control", "telemetry"].includes("${page}") ? document.querySelector("${compact ? "#setupDrawer" : "#dock"}") : document;
        const controls = [...(scope || document).querySelectorAll("button, a, select, input")].filter(visible);
        const unnamed = [...document.querySelectorAll("button, a")].filter(visible).filter((node) => !(node.getAttribute("aria-label") || node.title || node.textContent.trim())).map((node) => node.id || node.outerHTML.slice(0, 120));
        const smallTargets = controls.filter((node) => {
          if (!${profile.mobile}) return false;
          const r = node.getBoundingClientRect();
          return r.width < 39.95 || r.height < 39.95;
        }).map((node) => ({ id: node.id || node.textContent.trim().slice(0, 30), ...rect(node) }));
        const activePanel = document.querySelector("${compact ? "#sheetBody" : "#dock .panel-body"}");
        const panelOverflow = activePanel && getComputedStyle(activePanel).display !== "none" ? activePanel.scrollWidth > activePanel.clientWidth + 1 : false;
        const overflowNodes = panelOverflow ? [...activePanel.querySelectorAll("*")].filter(visible).filter((node) => {
          const r = node.getBoundingClientRect();
          return r.right > activePanel.getBoundingClientRect().right + 1 || node.scrollWidth > node.clientWidth + 1;
        }).slice(0, 12).map((node) => ({ tag: node.tagName, id: node.id, className: String(node.className), text: node.textContent.trim().slice(0, 50), clientWidth: node.clientWidth, scrollWidth: node.scrollWidth, ...rect(node) })) : [];
        const removedControls = ["hudScreenshot", "hudReset", "sceneQuick", "cameraPreset", "railPolicyTask", "policyStats", "playTab", "challenges", "challengeTab", "challengeHud"].filter((id) => document.getElementById(id));
        const panelTabs = document.querySelector("#panelTabs");
        const panelBody = document.querySelector("#dock .panel-body");
        const componentIssues = [];
        if ("${page}" === "appearance") {
          const cards = document.querySelector("#appearanceCards");
          if (!cards || getComputedStyle(cards).display !== "grid") componentIssues.push("appearance-grid");
          for (const swatch of [...document.querySelectorAll("#appearanceCards .swatch")].filter(visible)) {
            const box = swatch.getBoundingClientRect();
            if (box.height < 40 || box.height > 150) componentIssues.push("appearance-swatch-height:" + Math.round(box.height));
            const image = swatch.querySelector("img");
            if (image) {
              const imageBox = image.getBoundingClientRect();
              if (imageBox.right > box.right + 1 || imageBox.bottom > box.bottom + 1) componentIssues.push("appearance-image-bounds");
              if (image.complete && image.naturalWidth === 0) componentIssues.push("appearance-image-load");
            }
            const finish = swatch.closest(".cardlet")?.querySelector(".nm em");
            if (finish && getComputedStyle(finish).display !== "block") componentIssues.push("appearance-finish-layout");
          }
        }
        if ("${page}" === "control") {
          const panel = document.querySelector("#libControl .cmd-panel");
          if (!visible(panel)) componentIssues.push("control-panel-hidden");
          if (panel) {
            if ([...panel.querySelectorAll(".panel-heading, .panel-copy, .speed-note")].some(visible)) componentIssues.push("control-duplicate-copy");
            const settings = panel.querySelector(".command-settings");
            if (!settings || getComputedStyle(settings).display !== "grid") componentIssues.push("control-settings-grid");
            for (const label of [...panel.querySelectorAll(".command-settings label")].filter(visible)) {
              if (getComputedStyle(label).display !== "grid" || getComputedStyle(label).gridTemplateColumns.split(" ").length !== 3) componentIssues.push("control-label-grid");
              const labelBox = label.getBoundingClientRect();
              for (const child of [...label.children].filter(visible)) {
                const childBox = child.getBoundingClientRect();
                if (childBox.right > labelBox.right + 1 || childBox.left < labelBox.left - 1) componentIssues.push("control-child-bounds");
              }
            }
          }
        }
        if ("${page}" === "telemetry") {
          const panel = document.querySelector("#libTelemetry .monitor-panel");
          if (!visible(panel)) componentIssues.push("telemetry-panel-hidden");
          if (panel) {
            if ([...panel.querySelectorAll(".panel-heading")].some(visible)) componentIssues.push("telemetry-duplicate-heading");
            const chart = panel.querySelector("#actionChart");
            const chartBox = chart?.getBoundingClientRect();
            if (!chartBox || chartBox.width < 100 || Math.abs(chartBox.height - 132) > 2) componentIssues.push("telemetry-chart-size:" + Math.round(chartBox?.width || 0) + "x" + Math.round(chartBox?.height || 0));
            if (chart && chartBox && chartBox.right > panel.getBoundingClientRect().right + 1) componentIssues.push("telemetry-chart-bounds");
            if (chart) {
              try {
                const pixels = chart.getContext("2d").getImageData(0, 0, chart.width, chart.height).data;
                let drawnSamples = 0;
                for (let index = 3; index < pixels.length; index += 1600) if (pixels[index] > 0) drawnSamples++;
                if (drawnSamples < 10) componentIssues.push("telemetry-chart-blank");
              } catch { componentIssues.push("telemetry-chart-read"); }
            }
            const values = panel.querySelector(".action-values");
            if (!values || getComputedStyle(values).display !== "grid") componentIssues.push("telemetry-values-grid");
          }
        }
        if (!${compact} && ["appearance", "scene", "control", "telemetry"].includes("${page}")) {
          const dock = document.querySelector("#dock");
          const dockBox = dock.getBoundingClientRect();
          if (Math.abs(dockBox.top - 104) > 2) componentIssues.push("dock-top:" + Math.round(dockBox.top));
          const rightGap = innerWidth - dockBox.right;
          if (rightGap < 10 || rightGap > 28) componentIssues.push("dock-right:" + Math.round(rightGap));
        }
        const lens = document.querySelector("#hudLens");
        const themeButton = document.querySelector("#hudTheme");
        const menuDirection = ${compact} ? "sheet" : getComputedStyle(panelTabs).flexDirection;
        const contentOnLeft = ${compact} || !visible(panelBody) ? true : panelBody.getBoundingClientRect().right <= panelTabs.getBoundingClientRect().left + 1;
        const uniqueControls = document.querySelectorAll("#hudLens").length === 1 && document.querySelectorAll("#hudTheme").length === 1;
        const directControls = Boolean(lens && themeButton && (${compact} ? lens.closest("#scene") && themeButton.closest("#hudIcons") : lens.closest("#transport") && themeButton.closest(".top-status")));
        return {
          theme: document.documentElement.dataset.theme,
          documentOverflow: document.documentElement.scrollWidth > innerWidth + 1 || document.documentElement.scrollHeight > innerHeight + 1,
          panelOverflow, overflowNodes,
          outside, overlaps, unnamed, smallTargets, removedControls, menuDirection, contentOnLeft, uniqueControls, directControls, componentIssues,
          duplicateIds: [...document.querySelectorAll("[id]")].map((node) => node.id).filter((id, index, all) => all.indexOf(id) !== index),
        };
      })()`);
      const errors = runtimeErrors;
      runtimeErrors = [];
      const failed = selectionFailed || audit.theme !== theme || audit.documentOverflow || audit.panelOverflow || audit.outside.length || audit.overlaps.length || audit.unnamed.length || audit.smallTargets.length || audit.removedControls.length || audit.duplicateIds.length || audit.componentIssues.length || !audit.contentOnLeft || !audit.uniqueControls || !audit.directControls || (!compact && audit.menuDirection !== "column") || errors.length;
      report.push({ profile: profile.name, viewport: [profile.width, profile.height], dpr: deviceScaleFactor, theme, page, failed: Boolean(failed), selectionState, ...audit, errors });
      if (captureProfiles.has(profile.name)) {
        const screenshot = await send("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
        await writeFile(new URL(`${profile.name}-${theme}-${page}.png`, OUT), Buffer.from(screenshot.data, "base64"));
      }
    }
  }
  console.log(`${profile.name}: completed`);
  await writeFile(new URL("report.json", OUT), JSON.stringify(report, null, 2));
}
await writeFile(new URL("report.json", OUT), JSON.stringify(report, null, 2));
const summary = {
  profiles: selectedProfiles.length,
  themes: 2,
  pagesPerTheme: pages.length,
  checks: report.length,
  failed: report.filter((row) => row.failed).length,
  failures: report.filter((row) => row.failed),
};
await writeFile(new URL("summary.json", OUT), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, failures: summary.failures.slice(0, 20) }, null, 2));
ws.close();
await fetch(`${CDP}/json/close/${target.id}`).catch(() => {});
process.exitCode = summary.failed ? 1 : 0;
