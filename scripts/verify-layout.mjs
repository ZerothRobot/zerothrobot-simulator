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

async function inspect(name) {
  const errors = await evaluate(`(() => {
    const errors = [];
    const canvas = document.querySelector(".scene-canvas canvas");
    if (!canvas.width || canvas.width * canvas.height > 3840 * 2160) errors.push("pixel budget");
    if (Math.abs(canvas.width - canvas.height * canvas.clientWidth / canvas.clientHeight) > 3) errors.push("aspect");
    const value = document.querySelector("#leftJoystickValue");
    if (value.clientWidth && value.scrollWidth > value.clientWidth) errors.push("joystick");
    if (navigator.maxTouchPoints && !document.querySelector("#scene.comparison-active") && !value.clientWidth) errors.push("touch controls");
    const tabs = document.querySelector("#setupTabs");
    const used = [...tabs.children].reduce((sum, tab) => sum + tab.getBoundingClientRect().width, 0);
    if (Math.abs(used - tabs.clientWidth) > 1) errors.push("tab width");
    for (const node of document.querySelectorAll("#robotList button, #policyList button, #speedChip, #start, #reset, #setupTabs button, #topSelectors select, #heroMotions summary")) {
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
  await send("Page.navigate", { url: new URL("?robot=m1Edu", url).href });
  await waitFor('document.querySelector("#bootScreen.reveal") && !document.querySelector("#start").disabled', "ready");
  await evaluate('localStorage.setItem("zeroth-simulator-onboarding-v5","done"); localStorage.setItem("zeroth-simulator-lang","zh")');
  await send("Page.reload", {});
  await waitFor('document.querySelector("#bootScreen.reveal") && parseFloat(document.querySelector("#clock").textContent) > 0.5', "running");
  await evaluate('document.querySelector("#start").click()');
  await sleep(1200);
  const paused = await evaluate("drawCount");
  assert.ok(paused > 0);
  await sleep(600);
  assert.equal(await evaluate("drawCount"), paused, "paused drawing");
  await evaluate('document.querySelector("#start").click()');
  await waitFor(`drawCount > ${paused}`, "resume");
  for (const [width, height] of [[3840, 2160], [979, 540], [320, 568], [568, 320], [390, 844], [768, 1024], [1024, 768]]) {
    await resize(width, height, width < 2000);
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
    await inspect(`motion-${width}x${height}`);
    if (width >= 980) {
      const blocked = await evaluate(`[...document.querySelectorAll("#motionList button")].filter(node => {
        node.scrollIntoView({ block: "nearest" });
        const r = node.getBoundingClientRect();
        return !node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }).map(node => node.textContent)`);
      assert.deepEqual(blocked, []);
    }
  }
  assert.deepEqual(browser.runtimeErrors, []);
  console.log("Layout and rendering checks passed.");
} finally {
  await browser.close();
}
