// Copyright (c) 2026-2027 zh
/**
 * 内容：通过浏览器调试协议验证跨设备布局、像素预算和暂停时的绘制。
 * 用法：node scripts/verify-layout.mjs --url http://127.0.0.1:4173/ --cdp http://127.0.0.1:9222
 */
import assert from "node:assert/strict";
import { openBrowserSession } from "./lib/browser-harness.mjs";
import { parseBrowserArgs } from "./verify-browser.mjs";

const { url, cdp, out } = parseBrowserArgs(process.argv.slice(2));
const browser = await openBrowserSession({ cdp, outDir: out });
const { send, evaluate, waitFor, capture, sleep } = browser;

// 用实际绘制调用判断暂停状态，手柄轮询仍可继续执行。
function instrument() {
  localStorage.setItem("zeroth-simulator-onboarding-v5", "done");
  window.drawCount = 0;
  const proto = WebGL2RenderingContext.prototype;
  for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
    const draw = proto[name];
    proto[name] = function (...args) {
      window.drawCount++;
      return draw.apply(this, args);
    };
  }
}

async function resize(width, height, touch) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, mobile: touch, deviceScaleFactor: touch ? 2 : 1 });
  await send("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
  if (touch) await evaluate('document.body.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }))');
  await sleep(400);
}

// 用控件中心的真实触点检查嵌套文字是否拦截展开操作。
async function tapMotionPicker() {
  const point = await evaluate(`(() => {
    const rect = document.querySelector("#motionToggle").getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await waitFor('document.querySelector("#motionHud").open', "motion picker", 2500);
}

// 暂停后在默认站姿的躯干位置触摸，避免机器人移动影响命中测试。
async function inspectDrag(width, height) {
  await resize(width, height, true);
  // 根据悬停光标确定可抓取的网格，避免触点落在零件间隙。
  const point = await evaluate(`(() => {
    const canvas = document.querySelector("#trackerViewport canvas");
    const middle = innerHeight <= 480 ? innerHeight / 2 :
      (document.querySelector("#start").getBoundingClientRect().bottom + document.querySelector("#hudLens").getBoundingClientRect().top) / 2;
    for (const dy of [0, -12, 12, -24, 24, -36, 36]) {
      for (const dx of [0, -8, 8, -16, 16]) {
        const x = Math.round(innerWidth / 2 + dx);
        const y = Math.round(middle + dy);
        canvas.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y }));
        if (canvas.style.cursor === "pointer") return { x, y };
      }
    }
  })()`);
  assert.ok(point, "robot hit target");
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  try {
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: width * .72, y: point.y }] });
    await waitFor('document.querySelector(".drag-readout")?.offsetWidth', "drag readout", 3000);
    await inspect("drag-" + width + "x" + height);
  } finally {
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
}

async function inspect(name) {
  const errors = await evaluate(`(() => {
    const errors = [];
    const canvas = document.querySelector(".scene-canvas canvas");
    if (!canvas.width || canvas.width * canvas.height > 3840 * 2160) errors.push("pixel budget");
    if (Math.abs(canvas.width - canvas.height * canvas.clientWidth / canvas.clientHeight) > 3) errors.push("aspect");
    const value = document.querySelector("#leftJoystickValue");
    if (value.clientWidth && value.scrollWidth > value.clientWidth) errors.push("joystick");
    if (navigator.maxTouchPoints && !document.querySelector("#scene.comparison-active") && !value.clientWidth) errors.push("touch controls");
    if (document.querySelector("#hero, #inputMode, #controlSource, #osd")) errors.push("duplicate controls");
    const desktop = innerWidth >= 980;
    if (!!document.querySelector("#transport #policyList")?.offsetWidth !== desktop) errors.push("policy placement");
    if (!!document.querySelector("#topSelectors #policy").offsetWidth === desktop) errors.push("mobile selector");
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const centered = selector => {
      const rect = box(selector);
      if (rect.width && Math.abs(rect.left + rect.width / 2 - innerWidth / 2) > 1) errors.push(selector + " alignment");
    };
    centered(desktop ? "#transport" : "#topSelectors");
    if (!desktop) centered("#setupTabs");
    const panel = box("#lensPanel");
    for (const selectorName of ["#lensPanel", ".drag-readout"]) {
      const rect = box(selectorName);
      if (!rect.width) continue;
      if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight) errors.push(selectorName + " bounds");
      for (const selector of ["#leftJoystick", "#rightJoystick", "#hudLens", "#hudIcons", "#start", "#reset", "#transport"]) {
        const r = box(selector);
        if (r.width && rect.left < r.right && r.left < rect.right && rect.top < r.bottom && r.top < rect.bottom) {
          errors.push(selectorName + " overlap " + selector);
        }
      }
    }
    if (panel.width) {
      if (!desktop && innerHeight > 480) centered("#lensPanel");
      for (const node of document.querySelectorAll(".lens-row span, .lens-row output")) {
        const r = node.getBoundingClientRect();
        if (r.left < panel.left || r.right > panel.right || node.scrollWidth > node.clientWidth + 1) errors.push(node.id || node.textContent);
      }
    }
    const icon = document.querySelector("#topManual .manual-ic").getBoundingClientRect();
    const help = document.querySelector("#topManual").getBoundingClientRect();
    if (desktop && icon.width && (Math.abs(icon.x + icon.width / 2 - help.x - help.width / 2) > 1 ||
        Math.abs(icon.y + icon.height / 2 - help.y - help.height / 2) > 1)) errors.push("help alignment");
    for (const node of document.querySelectorAll("#panelTabs button, #setupTabs button, .body-vel span, .body-vel output, .tw")) {
      const rect = node.getBoundingClientRect();
      if (!rect.width) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      if (text.left < rect.left - 1 || text.right > rect.right + 1) errors.push(node.textContent.trim());
    }
    const tabs = document.querySelector("#setupTabs");
    const used = [...tabs.children].reduce((sum, tab) => sum + tab.getBoundingClientRect().width, 0);
    if (Math.abs(used - tabs.clientWidth) > 1) errors.push("tab width");
    for (const node of document.querySelectorAll("#robotList button, #policyList button, #speedChip, #start, #reset, #setupTabs button, #topSelectors select, #motionToggle, #hudLens")) {
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height || !node.getClientRects().length || node.closest("[hidden]")) continue;
      const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      if (!node.contains(target)) errors.push(node.id || node.textContent.trim());
    }
    return errors;
  })()`);
  await capture(name, { settleMs: 80 });
  assert.deepEqual(errors, [], name);
}

try {
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(${instrument})()` });
  await resize(1366, 768, false);
  await send("Page.navigate", { url: new URL("?robot=m1Edu&lang=zh", url).href });
  await waitFor('document.querySelector("#bootScreen.reveal") && parseFloat(document.querySelector("#clock").textContent) > 0.5', "running");
  await evaluate('document.querySelector("#start").click()');
  await sleep(1200);
  const paused = await evaluate("drawCount");
  assert.ok(paused > 0);
  await sleep(600);
  assert.equal(await evaluate("drawCount"), paused, "paused drawing");
  await evaluate('document.querySelector("#start").click()');
  await waitFor(`drawCount > ${paused}`, "resume");
  for (const [width, height] of [[1920, 1080], [3840, 2160], [979, 540], [320, 568], [568, 320], [390, 844], [768, 1024], [1024, 768]]) {
    await resize(width, height, width < 1400);
    await inspect(`viewport-${width}x${height}`);
    if (width === 320) {
      await evaluate('document.querySelector("#hudLang").click()');
      await sleep(300);
      await inspect("phone-en");
      await evaluate('document.querySelector("#hudLang").click()');
    }
  }
  await evaluate('document.querySelector("#policyList button:last-child").click()');
  await waitFor('document.querySelectorAll("#motionList button").length === 12 && !document.querySelector("#start").disabled', "motion list");
  for (const [width, height] of [[1280, 720], [980, 540], [1024, 480], [390, 844]]) {
    await resize(width, height, true);
    if (width >= 980) await tapMotionPicker();
    await inspect(`motion-${width}x${height}`);
    if (width >= 980) {
      const blocked = await evaluate(`[...document.querySelectorAll("#motionList button")].filter(node => {
        node.scrollIntoView({ block: "nearest" });
        const r = node.getBoundingClientRect();
        return !node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }).map(node => node.textContent)`);
      assert.deepEqual(blocked, []);
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
      assert.equal(await evaluate('document.querySelector("#motionHud").open'), false);
      await evaluate('document.querySelector("#motionToggle").click(); document.querySelector("#motionList button:nth-child(2)").click()');
      await waitFor('!document.querySelector("#start").disabled && !document.querySelector("#motionHud").open', "motion switch");
      assert.equal(await evaluate('document.querySelector("#motionClip").value === document.querySelector("#motionList button:nth-child(2)").dataset.motion'), true);
    } else {
      assert.ok(await evaluate('document.querySelector("#motionClip").offsetWidth > 0'));
    }
  }
  // 外观页签仅在 Roborigo 上显示，检查英文长标签及短窗口的面板边界。
  await resize(1280, 720, false);
  await send("Page.navigate", { url: new URL("?robot=origo&lang=en", url).href });
  await waitFor('document.documentElement.lang === "en" && document.querySelector("#bootScreen.reveal") && document.querySelector("#panelTabs [data-lib=appearance]").offsetWidth', "English tabs");
  await sleep(800);
  await waitFor('parseFloat(document.querySelector("#clock").textContent) > 0.3', "standing");
  await evaluate('document.querySelector("#start").click()');
  await inspectDrag(360, 600);
  await inspectDrag(568, 320);
  await evaluate('document.querySelector("#start").click()');
  // 录屏中的嵌入页面只占手机屏幕的一部分，单独检查短竖屏和横屏。
  await evaluate('document.querySelector("#hudLens").click()');
  await waitFor('!document.querySelector("#lensPanel").hidden && document.querySelector("#lensVertical").textContent.includes("%")', "lens readings");
  for (const [width, height] of [
    [320, 568], [360, 600], [375, 667], [390, 844], [393, 655], [412, 915], [430, 932],
    [568, 320], [667, 375], [740, 360], [812, 375], [844, 390], [915, 412], [768, 1024],
    [1024, 768], [1280, 720], [1366, 768], [1440, 900], [1920, 1080],
  ]) {
    await resize(width, height, width < 980);
    await inspect("lens-" + width + "x" + height);
  }
  await evaluate('document.querySelector("#hudLens").click()');
  for (const [width, height] of [[1280, 720], [980, 480], [1366, 768]]) {
    await resize(width, height, false);
    await evaluate('if (!document.querySelector("#dock").classList.contains("collapsed")) document.querySelector("#panelToggle").click()');
    await inspect("english-" + width);
    for (const tab of ["appearance", "scene", "control", "telemetry"]) {
      await evaluate('document.querySelector("#panelTabs [data-lib=' + tab + ']").click()');
      await inspect("english-" + width + "-" + tab);
    }
  }
  assert.deepEqual(browser.runtimeErrors, []);
  console.log("Layout and rendering checks passed.");
} finally {
  await browser.close();
}
