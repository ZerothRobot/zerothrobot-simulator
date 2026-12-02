// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    通过 Chrome DevTools Protocol 检查首页、文档页与 Simulator 的运行状态。
 *    覆盖语言切换、移动端菜单、文档深链、WASM 资源请求与模拟启动。
 *
 * 用法：
 *    1. npm run dev -- --port 5199 --host 127.0.0.1
 *    2. google-chrome --headless=new --remote-debugging-port=9222 --use-gl=swiftshader --enable-unsafe-swiftshader
 *    3. node scripts/browser-check.mjs
 *
 * 说明：
 *    脚本依赖本机 Chrome，不作为 npm test 的一部分；截图写入 .screenshots/。
 */

import { mkdir, writeFile } from "node:fs/promises";

const CDP = "http://127.0.0.1:9222";
const ORIGIN = "http://127.0.0.1:5199";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function newTarget() {
  const response = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
  return response.json();
}

async function closeTarget(id) {
  await fetch(`${CDP}/json/close/${id}`);
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map();
    const waiters = new Map();
    const errors = [];
    const responses = new Map();
    const requests = [];
    let nextId = 0;
    ws.onopen = () => resolve({
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const id = ++nextId;
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params }));
        });
      },
      waitEvent(method, timeout = 15000) {
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error(`timeout waiting ${method}`)), timeout);
          waiters.set(method, (params) => { clearTimeout(timer); waiters.delete(method); res(params); });
        });
      },
      errors, responses, requests,
      close() { ws.close(); },
    });
    ws.onerror = reject;
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const handler = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) handler.rej(new Error(`${message.error.code}: ${message.error.message}`));
        else handler.res(message.result);
        return;
      }
      if (message.method === "Runtime.exceptionThrown") {
        errors.push(`exception: ${message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text}`);
      }
      if (message.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(message.params.type)) {
        errors.push(`console.${message.params.type}: ${message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ")}`);
      }
      if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
        errors.push(`log: ${message.params.entry.text} ${message.params.entry.url || ""}`);
      }
      if (message.method === "Network.responseReceived") {
        responses.set(message.params.requestId, message.params.response.url);
      }
      if (message.method === "Network.loadingFinished") {
        const url = responses.get(message.params.requestId);
        if (url) requests.push({ url, bytes: message.params.encodedDataLength });
      }
      const waiter = waiters.get(message.method);
      if (waiter) waiter(message.params);
    };
  });
}

async function openPage({ url, width = 1440, height = 900, mobile = false }) {
  const target = await newTarget();
  const client = await connect(target.webSocketDebuggerUrl);
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await client.send("Log.enable");
  await client.send("Network.enable");
  await client.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  const loaded = client.waitEvent("Page.loadEventFired", 30000).catch(() => null);
  await client.send("Page.navigate", { url });
  await loaded;
  return { target, client };
}

async function evaluate(client, expression, timeout = 15000) {
  const result = await Promise.race([
    client.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout }),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`eval timeout: ${expression.slice(0, 80)}`)), timeout)),
  ]);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}

async function waitFor(client, expression, timeout, interval = 500) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await evaluate(client, expression).catch((error) => String(error));
    if (last) return last;
    await sleep(interval);
  }
  throw new Error(`timeout after ${timeout}ms: ${expression}\nlast=${JSON.stringify(last)}`);
}

async function screenshot(client, name) {
  await mkdir(".screenshots", { recursive: true });
  const result = await client.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(`.screenshots/${name}.png`, Buffer.from(result.data, "base64"));
  console.log(`screenshot .screenshots/${name}.png`);
}

async function finish(client, target) {
  client.close();
  await closeTarget(target.id);
}

const report = {};

// ---------- 首页 ----------
{
  const { target, client } = await openPage({ url: `${ORIGIN}/`, width: 1440, height: 900 });
  await waitFor(client, `!!document.querySelector(".hero-viewer.is-ready")`, 90000);
  await sleep(1000);
  const initial = await evaluate(client, `({
    canvases: document.querySelectorAll("#app canvas").length,
    ready: !!document.querySelector(".hero-viewer.is-ready"),
    error: document.querySelector("[data-hero-viewer]")?.dataset.error || null,
    touchAction: getComputedStyle(document.querySelector("[data-hero-viewer]")).touchAction,
    title: document.title,
    lang: document.documentElement.lang,
    skip: !!document.querySelector(".skip-link"),
    loadedBytes: performance.getEntriesByType("resource").filter((entry) => /STL|gz|origo\\.xml/.test(entry.name)).map((entry) => [entry.name.split("/").pop(), entry.transferSize]),
  })`);
  await evaluate(client, `document.querySelector("[data-language-toggle]").click()`);
  await sleep(1500);
  const afterSwitch = await evaluate(client, `({
    canvases: document.querySelectorAll("#app canvas").length,
    title: document.title,
    lang: document.documentElement.lang,
    menuLabel: document.querySelector("[data-menu-toggle]").getAttribute("aria-label"),
    viewerError: document.querySelector("[data-hero-viewer]")?.dataset.error || null,
  })`);
  await evaluate(client, `document.querySelector("[data-language-toggle]").click()`);
  await sleep(1500);
  const afterReturn = await evaluate(client, `({ canvases: document.querySelectorAll("#app canvas").length, title: document.title, lang: document.documentElement.lang })`);
  await screenshot(client, "home-desktop");
  report.home = { initial, afterSwitch, afterReturn, errors: client.errors };
  await finish(client, target);
}

// ---------- 首页移动端 ----------
{
  const { target, client } = await openPage({ url: `${ORIGIN}/`, width: 390, height: 844, mobile: true });
  await waitFor(client, `!!document.querySelector(".hero-viewer.is-ready")`, 90000);
  const before = await evaluate(client, `({
    touchAction: getComputedStyle(document.querySelector("[data-hero-viewer]")).touchAction,
    menuLabel: document.querySelector("[data-menu-toggle]").getAttribute("aria-label"),
    expanded: document.querySelector("[data-menu-toggle]").getAttribute("aria-expanded"),
    inert: document.querySelector("[data-mobile-nav]").inert,
  })`);
  await evaluate(client, `document.querySelector("[data-menu-toggle]").click()`);
  const open = await evaluate(client, `({
    expanded: document.querySelector("[data-menu-toggle]").getAttribute("aria-expanded"),
    label: document.querySelector("[data-menu-toggle]").getAttribute("aria-label"),
    inert: document.querySelector("[data-mobile-nav]").inert,
    visibility: getComputedStyle(document.querySelector("[data-mobile-nav]")).visibility,
  })`);
  await evaluate(client, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  const closed = await evaluate(client, `({
    expanded: document.querySelector("[data-menu-toggle]").getAttribute("aria-expanded"),
    inert: document.querySelector("[data-mobile-nav]").inert,
    visibility: getComputedStyle(document.querySelector("[data-mobile-nav]")).visibility,
  })`);
  await screenshot(client, "home-mobile");
  report.homeMobile = { before, open, closed, errors: client.errors };
  await finish(client, target);
}

// ---------- 文档 ----------
{
  const { target, client } = await openPage({ url: `${ORIGIN}/docs.html?lang=zh#architecture`, width: 1440, height: 900 });
  await waitFor(client, `!!document.querySelector(".docs-content h1")`, 20000);
  const initial = await evaluate(client, `({
    title: document.title,
    h1: document.querySelector(".docs-content h1").textContent,
    lang: document.documentElement.lang,
    active: document.querySelector(".docs-sidebar a.active")?.textContent,
    current: document.querySelector(".docs-sidebar a.active")?.getAttribute("aria-current"),
    toc: [...document.querySelectorAll(".docs-toc a")].map((a) => a.textContent),
  })`);
  await evaluate(client, `document.querySelector('.docs-sidebar a[href="#training"]').click()`);
  await sleep(1200);
  const navigated = await evaluate(client, `({
    hash: location.hash,
    title: document.title,
    h1: document.querySelector(".docs-content h1").textContent,
    active: document.querySelector(".docs-sidebar a.active")?.textContent,
  })`);
  await evaluate(client, `document.querySelector("[data-language-toggle]").click()`);
  await sleep(1000);
  const english = await evaluate(client, `({
    search: location.search,
    hash: location.hash,
    title: document.title,
    h1: document.querySelector(".docs-content h1").textContent,
    lang: document.documentElement.lang,
  })`);
  await screenshot(client, "docs-desktop");
  report.docs = { initial, navigated, english, errors: client.errors };
  await finish(client, target);
}

// ---------- 文档深链 ----------
{
  const { target, client } = await openPage({ url: `${ORIGIN}/docs.html?lang=zh#overview/capabilities`, width: 1440, height: 900 });
  await waitFor(client, `!!document.querySelector(".docs-content h1")`, 20000);
  await sleep(1000);
  const deep = await evaluate(client, `({
    hash: location.hash,
    h1: document.querySelector(".docs-content h1").textContent,
    scrollY: window.scrollY,
    top: document.getElementById("capabilities")?.getBoundingClientRect().top,
    hasTocTarget: !!document.querySelector('.docs-toc a[href*="/capabilities"]'),
  })`);
  report.docsDeepLink = { deep, errors: client.errors };
  await finish(client, target);
}

// ---------- Simulator ----------
{
  const { target, client } = await openPage({ url: `${ORIGIN}/simulator/`, width: 1440, height: 900 });
  await waitFor(client, `document.querySelector("#engineState")?.textContent.includes("已就绪")`, 180000, 1000);
  await sleep(1000);
  await evaluate(client, `localStorage.removeItem("zeroth-simulator-onboarding-v2")`);
  const reloaded = client.waitEvent("Page.loadEventFired", 30000);
  await client.send("Page.reload");
  await reloaded;
  await waitFor(client, `document.querySelector("#engineState")?.textContent.includes("已就绪")`, 180000, 1000);
  await waitFor(client, `!document.querySelector("#onboarding")?.hidden`, 30000, 250);
  const onboardingInitial = await evaluate(client, `({ visible: !document.querySelector("#onboarding").hidden, title: document.querySelector("#guideTitle").textContent, step: document.querySelector("#guideStep").textContent, target: document.querySelector("#trackerViewport").classList.contains("guide-target-active") })`);
  const typography = await evaluate(client, `({ pixelFontLoaded: document.fonts.check("14px Silkscreen"), selectorFontSize: parseFloat(getComputedStyle(document.querySelector("#policy")).fontSize), tutorialFontSize: parseFloat(getComputedStyle(document.querySelector("#guideDescription")).fontSize) })`);
  if (!typography.pixelFontLoaded || typography.selectorFontSize < 12 || typography.tutorialFontSize < 12) throw new Error(`Simulator typography did not load at the expected size: ${JSON.stringify(typography)}`);
  await screenshot(client, "simulator-onboarding");
  await evaluate(client, `document.querySelector("#guideSkip").click()`);
  const onboardingSkipped = await evaluate(client, `({ visible: !document.querySelector("#onboarding").hidden, stored: localStorage.getItem("zeroth-simulator-onboarding-v2") })`);
  await evaluate(client, `document.querySelector("#topTools summary").click(); document.querySelector("#onboardingReplay").click()`);
  const onboardingReplay = await evaluate(client, `({ visible: !document.querySelector("#onboarding").hidden, step: document.querySelector("#guideStep").textContent, menuClosed: !document.querySelector("#topTools").open })`);
  await evaluate(client, `document.querySelector("#guideNext").click()`);
  const onboardingNext = await evaluate(client, `({ step: document.querySelector("#guideStep").textContent, target: document.querySelector("#topSelectors").classList.contains("guide-target-active") })`);
  await evaluate(client, `document.querySelector("#guideNext").click()`);
  const onboardingWalk = await evaluate(client, `({ step: document.querySelector("#guideStep").textContent, title: document.querySelector("#guideTitle").textContent, description: document.querySelector("#guideDescription").textContent, target: document.querySelector("#trackerViewport").classList.contains("guide-target-active") })`);
  await evaluate(client, `document.querySelector("#guideNext").click()`);
  const onboardingControl = await evaluate(client, `({ step: document.querySelector("#guideStep").textContent, title: document.querySelector("#guideTitle").textContent, target: document.querySelector("#leftJoystick").classList.contains("guide-target-active") && document.querySelector("#rightJoystick").classList.contains("guide-target-active") })`);
  await evaluate(client, `document.querySelector("#guideNext").click()`);
  const onboardingTools = await evaluate(client, `({ step: document.querySelector("#guideStep").textContent, target: document.querySelector("#topTools").classList.contains("guide-target-active") })`);
  await evaluate(client, `document.querySelector("#guideSkip").click()`);
  if (!onboardingInitial.visible || !onboardingInitial.target || onboardingSkipped.visible || onboardingSkipped.stored !== "done" || !onboardingReplay.visible || !onboardingReplay.menuClosed || !onboardingNext.target || !onboardingWalk.title.includes("双击/长按地面") || !onboardingWalk.description.includes("按 Escape") || !onboardingWalk.target || !onboardingControl.target || !onboardingControl.title.includes("手动控制") || !onboardingTools.target) throw new Error(`Onboarding flow failed: ${JSON.stringify({ onboardingInitial, onboardingSkipped, onboardingReplay, onboardingNext, onboardingWalk, onboardingControl, onboardingTools })}`);
  const resources = await evaluate(client, `performance.getEntriesByType("resource").filter((entry) => /\\.gz$|\\.wasm|STL|onnx/.test(entry.name)).map((entry) => ({ name: entry.name.replace(location.origin, ""), transfer: entry.transferSize, encoded: entry.encodedBodySize }))`);
  const joystickLayout = await evaluate(client, `(() => {
    const read = (id) => {
      const root = document.querySelector(id);
      const card = root.getBoundingClientRect();
      const base = root.querySelector(".joystick-base").getBoundingClientRect();
      return { width: card.width, height: card.height, baseWidth: base.width, baseHeight: base.height, label: root.querySelector(".joystick-label strong").textContent };
    };
    return { left: read("#leftJoystick"), right: read("#rightJoystick") };
  })()`);
  if (joystickLayout.left.width !== joystickLayout.right.width || joystickLayout.left.baseWidth !== joystickLayout.right.baseWidth || joystickLayout.left.baseHeight !== joystickLayout.right.baseHeight) throw new Error(`Virtual joysticks do not share a consistent layout: ${JSON.stringify(joystickLayout)}`);
  const groundPoint = await evaluate(client, `window.__simulatorDebug.scenePointToClient(1, 1)`);
  await evaluate(client, `(() => {
    const canvas = document.querySelector(".scene-canvas canvas");
    const point = ${JSON.stringify(groundPoint)};
    canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, button: 0, detail: 2, clientX: point.x, clientY: point.y }));
  })()`);
  const autoWalk = await waitFor(client, `window.__simulatorDebug?.policyState?.().walkTarget !== null`, 5000, 100);
  const targetState = await evaluate(client, `(() => { const state = window.__simulatorDebug.policyState(); return { target: state.walkTarget, startLabel: document.querySelector("#start").textContent, command: state.command, base: state.base }; })()`);
  const walkCommandActive = targetState.command.some((value) => Math.abs(value) > .05);
  await sleep(1000);
  const walkProgress = await evaluate(client, `(() => { const state = window.__simulatorDebug.policyState(); return { elapsed: state.elapsed, base: state.base }; })()`);
  const baseDisplacement = Math.hypot(walkProgress.base[0] - targetState.base[0], walkProgress.base[1] - targetState.base[1]);
  const walkArrived = await waitFor(client, `window.__simulatorDebug.policyState().walkTarget === null`, 10000, 150);
  const arrivedState = await evaluate(client, `(() => { const state = window.__simulatorDebug.policyState(); return { elapsed: state.elapsed, command: state.command, base: state.base }; })()`);
  const nextGroundPoint = await evaluate(client, `window.__simulatorDebug.scenePointToClient(-1, 1)`);
  await evaluate(client, `(() => { const canvas = document.querySelector(".scene-canvas canvas"); const point = ${JSON.stringify(nextGroundPoint)}; canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, button: 0, detail: 2, clientX: point.x, clientY: point.y })); })()`);
  const secondTarget = await waitFor(client, `window.__simulatorDebug?.policyState?.().walkTarget !== null`, 5000, 100);
  await evaluate(client, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", bubbles: true }));`);
  const manualTakeover = await evaluate(client, `window.__simulatorDebug.policyState().walkTarget === null`);
  await evaluate(client, `window.dispatchEvent(new KeyboardEvent("keyup", { key: "w", bubbles: true }));`);
  if (!autoWalk || !targetState.target || targetState.startLabel !== "暂停" || !walkCommandActive || walkProgress.elapsed <= 0 || baseDisplacement < .08 || !walkArrived || arrivedState.command.some((value) => Math.abs(value) > .001) || !secondTarget || !manualTakeover) throw new Error(`Point navigation interaction failed: ${JSON.stringify({ groundPoint, targetState, walkProgress, baseDisplacement, arrivedState, secondTarget, manualTakeover })}`);
  const state = await evaluate(client, `({
    status: document.querySelector("#engineState").textContent,
    canvases: document.querySelectorAll("canvas").length,
    debug: typeof window.__simulatorDebug,
    clock: document.querySelector("#clock").textContent,
    toast: document.querySelector("#toast").hidden,
    exitHidden: document.querySelector("#exitFullscreen").hidden,
    dockVisible: !document.querySelector("#dock").hidden,
    tabsHidden: document.querySelector("#setupTabs").hidden,
    libCount: document.querySelectorAll("#dock .lib").length,
    cmdInLib: document.querySelector("#libControl").contains(document.querySelector("#cmdPanel")),
    monitorInLib: document.querySelector("#libTelemetry").contains(document.querySelector("#monitorPanel")),
    appearanceCards: document.querySelectorAll("#appearanceCards [data-appearance]").length,
    sceneCards: document.querySelectorAll("#sceneCards [data-scene-preset]").length,
  })`);
  if (!state.dockVisible || !state.tabsHidden || state.libCount !== 4 || !state.cmdInLib || !state.monitorInLib || state.appearanceCards < 6 || state.sceneCards < 5) throw new Error(`Desktop dock/library layout failed: ${JSON.stringify(state)}`);
  await sleep(400);
  const tele = await evaluate(client, `({ expanded: !document.querySelector("#libTelemetry").classList.contains("collapsed"), monitorVisible: !!document.querySelector("#monitorPanel").offsetParent, joints: document.querySelectorAll("#devJoints .dev-joint").length, controlExpanded: !document.querySelector("#libControl").classList.contains("collapsed") })`);
  if (!tele.expanded || !tele.monitorVisible || tele.joints < 10 || !tele.controlExpanded) throw new Error(`遥测/控制库默认展开与关节回传失败: ${JSON.stringify(tele)}`);
  await evaluate(client, `document.querySelector('#appearanceCards [data-appearance="black"]').click()`);
  const apSel = await evaluate(client, `document.querySelector('#appearanceCards [data-appearance="black"]').classList.contains("sel")`);
  if (!apSel) throw new Error("外观卡片选中态失败");
  await evaluate(client, `document.querySelector('#appearanceCards [data-appearance="titanium"]').click()`);
  const waitReady = () => waitFor(client, `document.querySelector("#engineState").textContent.includes("已就绪")`, 30000, 300);
  await evaluate(client, `document.querySelector('#sceneCards [data-scene-preset="slope"]').click()`);
  await waitFor(client, `window.__simulatorDebug.navDiag().kind === "slope"`, 15000, 200);
  await waitReady();
  await evaluate(client, `document.querySelector('#sceneCards [data-scene-preset="flat"]').click()`);
  await waitFor(client, `window.__simulatorDebug.navDiag().kind === "flat"`, 15000, 200);
  await waitReady();
  const setRunning = (want) => evaluate(client, `(() => { const button = document.querySelector("#start"); if ((button.textContent === "暂停") !== ${want}) button.click(); })()`);
  await setRunning(true);
  await sleep(2500);
  const running = await evaluate(client, `({ clock: document.querySelector("#clock").textContent, status: document.querySelector("#engineState").textContent, debug: window.__simulatorDebug?.policyState?.() })`);
  await setRunning(false);
  await screenshot(client, "simulator-desktop");
  await evaluate(client, `(() => { const select = document.querySelector("#policy"); select.value = "origoSuperMimic"; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await waitFor(client, `window.__simulatorDebug?.policyState?.().mode === "supermimic" && document.querySelector("#scene").classList.contains("comparison-active")`, 180000, 1000);
  await evaluate(client, `(() => { const select = document.querySelector("#motionClip"); select.value = "walk1_subject1"; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await sleep(500);
  await setRunning(true);
  await sleep(1800);
  const supermimic = await evaluate(client, `(() => {
    const state = window.__simulatorDebug.policyState();
    return { key: state.key, mode: state.mode, input: state.obsSize, goal: state.goalSize, output: state.output, motion: state.motion, frame: state.frame, elapsed: state.elapsed, base: state.base, actionRange: [Math.min(...state.actions), Math.max(...state.actions)], firstAction: state.firstAction, firstObsHead: state.firstObs.slice(0, 15), firstGoalHead: state.firstGoal.slice(0, 15), observationHead: state.obs.slice(0, 12), goalHead: state.goal.slice(0, 15), comparison: state.comparison, clock: document.querySelector("#motionClock").textContent, ghostVisible: [...document.querySelectorAll("#trackerViewport canvas")].length === 1 && !document.querySelector("#motionHud").hidden };
  })()`);
  await setRunning(false);
  await screenshot(client, "simulator-supermimic-ghost");
  const supermimicResources = await evaluate(client, `performance.getEntriesByType("resource").filter((entry) => entry.name.includes("origo-supermimic") || entry.name.includes("/motions/")).map((entry) => ({ name: entry.name.replace(location.origin, ""), transfer: entry.transferSize, encoded: entry.encodedBodySize }))`);
  const motionRuns = [];
  for (const id of ["dance2_subject3", "jumps1_subject5", "fallAndGetUp3_subject1"]) {
    await evaluate(client, `(() => { const select = document.querySelector("#motionClip"); select.value = "${id}"; select.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await sleep(250);
    await setRunning(true);
    await sleep(500);
    await setRunning(false);
    motionRuns.push(await evaluate(client, `(() => { const s = window.__simulatorDebug.policyState(); return { motion: s.motion, frame: s.frame, observation: s.obsSize, goal: s.goalSize, baseHeight: s.base[2] }; })()`));
  }
  await client.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(500);
  const comparisonMobile = await evaluate(client, `(() => {
    const bounds = (id) => { const rect = document.querySelector(id).getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height }; };
    return { reference: getComputedStyle(document.querySelector("#referencePanel")).display, tracker: bounds("#trackerPanel"), topbar: bounds(".top-bar"), canvases: document.querySelectorAll(".comparison-viewport canvas").length, hud: !document.querySelector("#motionHud").hidden };
  })()`);
  if (comparisonMobile.reference !== "none" || comparisonMobile.canvases !== 1 || comparisonMobile.tracker.top < comparisonMobile.topbar.bottom || !comparisonMobile.hud) throw new Error(`SuperMimic 移动端应为单视口并显示参考虚影 HUD: ${JSON.stringify(comparisonMobile)}`);
  await screenshot(client, "simulator-supermimic-mobile");
  await evaluate(client, `document.querySelector("#topTools summary").click()`);
  const projectLinkLayout = await evaluate(client, `(() => {
    const link = document.querySelector(".gh-link");
    const icon = link.querySelector("svg").getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    return { iconWidth: icon.width, iconHeight: icon.height, linkHeight: linkRect.height, iconTop: icon.top, iconBottom: icon.bottom, linkTop: linkRect.top, linkBottom: linkRect.bottom, display: getComputedStyle(link).display };
  })()`);
  if (projectLinkLayout.iconWidth < 16 || projectLinkLayout.iconHeight < 16 || projectLinkLayout.iconTop < projectLinkLayout.linkTop || projectLinkLayout.iconBottom > projectLinkLayout.linkBottom || !projectLinkLayout.display.includes("flex")) throw new Error(`GitHub project link icon is misaligned: ${JSON.stringify(projectLinkLayout)}`);
  await screenshot(client, "simulator-tools-mobile");
  await evaluate(client, `document.querySelector("#topTools summary").click()`);
  const responsiveLayouts = [];
  for (const width of [320, 390, 560, 561, 768, 1024]) {
    await client.send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width <= 560 });
    await sleep(300);
    const layout = await evaluate(client, `(() => {
      const topbar = document.querySelector(".top-bar");
      const topbarRect = topbar.getBoundingClientRect();
      const trackerRect = document.querySelector("#trackerPanel").getBoundingClientRect();
      const leftStick = document.querySelector("#leftJoystick").getBoundingClientRect();
      const rightStick = document.querySelector("#rightJoystick").getBoundingClientRect();
      return { width: innerWidth, topbarBottom: topbarRect.bottom, topbarScrollWidth: topbar.scrollWidth, topbarClientWidth: topbar.clientWidth, topbarLeft: topbarRect.left, topbarRight: topbarRect.right, trackerTop: trackerRect.top, mobileIA: document.querySelector("#dock").hidden && !document.querySelector("#setupTabs").hidden && document.querySelector("#setupDrawer").hidden, leftStick: { left: leftStick.left, right: leftStick.right, width: leftStick.width }, rightStick: { left: rightStick.left, right: rightStick.right, width: rightStick.width } };
    })()`);
    if (layout.trackerTop < layout.topbarBottom || layout.topbarScrollWidth > layout.topbarClientWidth + 1 || layout.topbarLeft < 0 || layout.topbarRight > width || layout.leftStick.left < 0 || layout.rightStick.right > width || layout.leftStick.width !== layout.rightStick.width || !layout.mobileIA) {
      throw new Error(`Simulator layout overlaps or overflows at ${width}px: ${JSON.stringify(layout)}`);
    }
    responsiveLayouts.push(layout);
  }
  // 移动底部 tab 单开抽屉：点外观展开、再点收起。
  await client.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(300);
  await evaluate(client, `document.querySelector('#setupTabs [data-lib="appearance"]').click()`);
  const drawerOpen = await evaluate(client, `({ open: !document.querySelector("#setupDrawer").hidden, hasLib: document.querySelector("#setupDrawer").contains(document.querySelector("#libAppearance")), aria: document.querySelector('#setupTabs [data-lib="appearance"]').getAttribute("aria-expanded") })`);
  await evaluate(client, `document.querySelector('#setupTabs [data-lib="appearance"]').click()`);
  const drawerClosed = await evaluate(client, `document.querySelector("#setupDrawer").hidden`);
  if (!drawerOpen.open || !drawerOpen.hasLib || drawerOpen.aria !== "true" || !drawerClosed) throw new Error(`移动底部 tab 抽屉单开/收起失败: ${JSON.stringify({ drawerOpen, drawerClosed })}`);
  await client.send("Emulation.setDeviceMetricsOverride", { width: 640, height: 360, deviceScaleFactor: 1, mobile: true });
  await sleep(400);
  const landscape = await evaluate(client, `(() => {
    const rect = (s) => document.querySelector(s).getBoundingClientRect();
    const left = rect("#leftJoystick"), right = rect("#rightJoystick"), bar = rect(".top-bar");
    const topbar = document.querySelector(".top-bar");
    return { width: 640, height: 360, sticksInView: left.bottom <= innerHeight && right.bottom <= innerHeight && left.top > bar.bottom, topbarFits: topbar.scrollWidth <= topbar.clientWidth + 1 };
  })()`);
  if (!landscape.sticksInView || !landscape.topbarFits) throw new Error(`横屏布局失败（摇杆被顶出视口或顶栏溢出）: ${JSON.stringify(landscape)}`);
  responsiveLayouts.push(landscape);
  await client.send("Emulation.clearDeviceMetricsOverride");
  report.simulator = { onboardingInitial, onboardingSkipped, onboardingReplay, onboardingNext, onboardingWalk, onboardingControl, onboardingTools, typography, joystickLayout, targetState, walkProgress, baseDisplacement, arrivedState, manualTakeover, state, tele, running, supermimic, supermimicResources, motionRuns, comparisonMobile, projectLinkLayout, responsiveLayouts, resources, errors: client.errors };
  await finish(client, target);
}

// ---------- 地形碰撞与长按导航回归 ----------
{
  const { target, client } = await openPage({ url: `${ORIGIN}/simulator/`, width: 1440, height: 900 });
  await waitFor(client, `document.querySelector("#engineState")?.textContent.includes("已就绪")`, 180000, 1000);
  await waitFor(client, `typeof window.__simulatorDebug === "object"`, 30000, 300);
  await evaluate(client, `document.querySelector("#onboarding")?.hidden || document.querySelector("#guideSkip").click()`);
  const applyAndWait = async () => {
    await evaluate(client, `window.__simulatorDebug.applyTerrain()`);
    await waitFor(client, `document.querySelector("#engineState").textContent.includes("已就绪")`, 30000, 300);
    await sleep(300);
  };
  const walkSample = async (seconds) => {
    await evaluate(client, `if (document.querySelector("#start").textContent === "开始") document.querySelector("#start").click()`);
    await sleep(400);
    await evaluate(client, `document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "w", bubbles: true, cancelable: true }))`);
    const samples = [];
    for (let i = 0; i < seconds * 2; i += 1) {
      await sleep(500);
      samples.push(await evaluate(client, `(() => { const s = window.__simulatorDebug.policyState(); return { x: s.base[0], z: s.base[2], tc: Number(document.querySelector("#terrainContactCount").textContent) }; })()`));
    }
    await evaluate(client, `document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "w", bubbles: true, cancelable: true }))`);
    await evaluate(client, `if (document.querySelector("#start").textContent === "暂停") document.querySelector("#start").click()`);
    return samples;
  };
  await evaluate(client, `window.__simulatorDebug.setTerrain("flat", [{ kind: "platform", x: 1.5, y: 0, yaw: 0, length: 1.8, width: 1.8, height: 0.3 }])`);
  await applyAndWait();
  const platformSamples = await walkSample(4);
  const platformEnd = platformSamples.at(-1);
  const platformBlocked = platformEnd.x > 0.3 && platformEnd.x < 0.62 && platformSamples.some((s) => s.tc > 2);
  await evaluate(client, `window.__simulatorDebug.setTerrain("flat", [{ kind: "ramp", x: 1.6, y: 0, yaw: 0, length: 2.4, width: 1.8, height: 0.36, slope: 15 }])`);
  await applyAndWait();
  // 步态约 0.13 m/s：从原点走到坡面并爬升 0.12 m 需要约 10 s，窗口留到 14 s。
  const rampSamples = await walkSample(14);
  const rampClimbed = Math.max(...rampSamples.map((s) => s.z)) - rampSamples[0].z > 0.12;
  await evaluate(client, `window.__simulatorDebug.setTerrain("flat", [])`);
  await applyAndWait();
  // 场景预设已移入工具菜单：验证预设切换仍同步物理碰撞，再回到平地做长按回归。
  const waitReady = () => waitFor(client, `document.querySelector("#engineState").textContent.includes("已就绪")`, 30000, 300);
  const clickPreset = async (kind) => {
    await evaluate(client, `document.querySelector('[data-scene-preset="${kind}"]').click()`);
    // kind 在点击被接受时同步写入；若上一次应用仍忙则点击被忽略，kind 不变 → 超时暴露。
    await waitFor(client, `window.__simulatorDebug.navDiag().kind === "${kind}"`, 15000, 200);
    await waitReady();
    await sleep(500);
  };
  await clickPreset("stairs");
  const stairsKind = await evaluate(client, `window.__simulatorDebug.navDiag().kind`);
  await clickPreset("flat");
  const flatKind = await evaluate(client, `window.__simulatorDebug.navDiag().kind`);
  if (stairsKind !== "stairs" || flatKind !== "flat") throw new Error(`工具菜单场景预设未生效: ${JSON.stringify({ stairsKind, flatKind })}`);
  await client.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(400);
  const longPress = await evaluate(client, `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const canvas = document.querySelector("#trackerViewport canvas");
    const point = window.__simulatorDebug.scenePointToClient(1, 1);
    const opts = (extra) => Object.assign({ pointerId: 21, pointerType: "touch", isPrimary: true, button: 0, buttons: 1, clientX: point.x, clientY: point.y, bubbles: true, cancelable: true }, extra);
    canvas.dispatchEvent(new PointerEvent("pointerdown", opts()));
    await sleep(650);
    const target = window.__simulatorDebug.policyState().walkTarget;
    canvas.dispatchEvent(new PointerEvent("pointerup", opts({ buttons: 0 })));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await sleep(150);
    return { set: target !== null, cleared: window.__simulatorDebug.policyState().walkTarget === null };
  })()`);
  if (!platformBlocked || !rampClimbed || !longPress.set || !longPress.cleared) throw new Error(`地形碰撞/长按回归失败: ${JSON.stringify({ platformEnd, platformBlocked, rampClimbed, longPress })}`);
  report.terrainRegression = { platformEnd, platformBlocked, rampClimbed, longPress, errors: client.errors };
  await finish(client, target);
}

console.log(JSON.stringify(report, null, 2));
