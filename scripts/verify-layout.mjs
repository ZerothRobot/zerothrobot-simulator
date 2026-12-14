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
