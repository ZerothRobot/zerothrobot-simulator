import { mkdir, writeFile } from "node:fs/promises";

const ORIGIN = process.env.CAPTURE_URL || "http://127.0.0.1:5173/";
const CDP = process.env.CAPTURE_CDP || "http://127.0.0.1:9222";
const OUT = new URL(process.env.CAPTURE_OUT || "../.screenshots/product-appearance-final/", import.meta.url);
await mkdir(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const target = await (await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let nextId = 0;
const pending = new Map();
const runtimeErrors = [];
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
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
};
await send("Page.enable");
await send("Runtime.enable");
async function waitFor(expression, label, timeout = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await evaluate(expression).catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`timeout: ${label}`);
}
async function capture(name) {
  await sleep(1000);
  const shot = await send("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
  await writeFile(new URL(`${name}.png`, OUT), Buffer.from(shot.data, "base64"));
}
async function selectRobot(key) {
  await evaluate(`document.querySelector("#robotList [data-robot='${key}']")?.click()`);
  await waitFor(`document.querySelector("#robotList [data-robot='${key}']")?.getAttribute("aria-pressed") === "true" && !document.querySelector("#start")?.disabled`, `select ${key}`);
  await sleep(400);
}
async function selectFlat(mobile) {
  const tabs = mobile ? "#setupTabs" : "#panelTabs";
  const body = mobile ? "#sheetBody" : "#libScene";
  await evaluate(`document.querySelector("${tabs} [data-lib='scene']").click()`);
  await sleep(150);
  await evaluate(`document.querySelector("${body} [data-scene-preset='flat']").click()`);
  await sleep(400);
  await evaluate(mobile ? `document.querySelector("#sheetClose")?.click()` : `if (!document.querySelector("#dock").classList.contains("collapsed")) document.querySelector("#panelToggle").click()`);
}
const checks = [];
const check = (name, value, details = null) => {
  checks.push({ name, pass: Boolean(value), details });
  if (!value) throw new Error(`check failed: ${name}: ${JSON.stringify(details)}`);
};

for (const profile of [{ name: "desktop", width: 1440, height: 1000, mobile: false }, { name: "phone", width: 390, height: 844, mobile: true }]) {
  await send("Emulation.setDeviceMetricsOverride", { width: profile.width, height: profile.height, deviceScaleFactor: 1, mobile: profile.mobile });
  await send("Emulation.setTouchEmulationEnabled", { enabled: profile.mobile, maxTouchPoints: profile.mobile ? 5 : 1 });
  await send("Page.navigate", { url: `${ORIGIN}?robot=m1Edu` });
  await sleep(300);
  await evaluate(`localStorage.setItem("zeroth-simulator-onboarding-v5", "done"); localStorage.setItem("origo-simulator-quality", "full"); localStorage.setItem("zeroth-sim-theme", "light"); localStorage.removeItem("zeroth-simulator-panel")`);
  await send("Page.reload", { ignoreCache: true });
  await waitFor(`document.querySelector("#bootScreen")?.classList.contains("reveal") && !document.querySelector("#start")?.disabled`, `${profile.name} ready`);
  await evaluate(`document.querySelector("dialog[open]")?.close()`);
  await selectFlat(profile.mobile);

  const m1Ui = await evaluate(`(() => {
    const hidden = [...document.querySelectorAll('#panelTabs [data-lib="appearance"], #setupTabs [data-lib="appearance"]')].every((tab) => tab.hidden && getComputedStyle(tab).display === "none");
    document.querySelector('#setupTabs [data-lib="appearance"]')?.click();
    document.querySelector('#panelTabs [data-lib="appearance"]')?.click();
    return {
      hidden,
      cards: document.querySelectorAll('#appearanceCards [data-appearance]').length,
      drawerClosed: document.querySelector('#setupDrawer').hidden,
      desktopClosed: document.querySelector('#dock').classList.contains('collapsed'),
      labels: [...document.querySelectorAll('#robotList [data-robot] b')].map((node) => node.textContent),
      materials: window.__simulatorDebug?.robotAppearanceInfo?.() || [],
    };
  })()`);
  check(`${profile.name}: M1 不显示皮肤入口`, m1Ui.hidden && m1Ui.cards === 0 && (profile.mobile ? m1Ui.drawerClosed : m1Ui.desktopClosed), m1Ui);
  check(`${profile.name}: Bridge 显示为 M3`, m1Ui.labels.includes("M3"), m1Ui.labels);
  const m1Base = m1Ui.materials.find((item) => item.link === "base_link");
  const m1Brand = m1Ui.materials.find((item) => item.link === "base_link" && item.brandTextures === 1);
  check(`${profile.name}: M1 石墨材质与青色标志`, m1Ui.materials.length === 0 || (m1Base?.ruled && m1Base?.ruleBase?.[0] > .13 && m1Base?.ruleBase?.[0] < .19 && m1Base?.roughness === .46 && m1Base?.metalness === .22 && m1Brand?.brandMap?.loaded), { m1Base, m1Brand });
  await capture(`${profile.name}-m1-product`);

  await selectRobot("origo");
  await evaluate(`document.querySelector("${profile.mobile ? "#setupTabs" : "#panelTabs"} [data-lib='appearance']").click()`);
  await sleep(300);
  const origoUi = await evaluate(`(() => ({
    visible: [...document.querySelectorAll('#panelTabs [data-lib="appearance"], #setupTabs [data-lib="appearance"]')].every((tab) => !tab.hidden && getComputedStyle(tab).display !== "none"),
    cards: document.querySelectorAll('#appearanceCards [data-appearance]').length,
    previews: [...document.querySelectorAll('#appearanceCards img')].map((img) => img.getAttribute('src')),
    open: ${profile.mobile ? "!document.querySelector('#setupDrawer').hidden" : "!document.querySelector('#dock').classList.contains('collapsed')"},
  }))()`);
  check(`${profile.name}: Roborigo 保留六套皮肤`, origoUi.visible && origoUi.cards === 6 && origoUi.open && origoUi.previews.every((src) => src.includes("/origo/")), origoUi);
  await capture(`${profile.name}-roborigo-skins`);

  await selectRobot("bridge");
  const m3Ui = await evaluate(`(() => ({
    hidden: [...document.querySelectorAll('#panelTabs [data-lib="appearance"], #setupTabs [data-lib="appearance"]')].every((tab) => tab.hidden && getComputedStyle(tab).display === "none"),
    cards: document.querySelectorAll('#appearanceCards [data-appearance]').length,
    drawerClosed: document.querySelector('#setupDrawer').hidden,
    desktopClosed: document.querySelector('#dock').classList.contains('collapsed'),
    materials: window.__simulatorDebug?.robotAppearanceInfo?.() || [],
  }))()`);
  check(`${profile.name}: M3 隐藏并收起皮肤`, m3Ui.hidden && m3Ui.cards === 0 && (profile.mobile ? m3Ui.drawerClosed : m3Ui.desktopClosed), m3Ui);
  const m3Base = m3Ui.materials.find((item) => item.link === "base_link");
  const m3Head = m3Ui.materials.find((item) => item.link === "head_link");
  const m3LeftFoot = m3Ui.materials.find((item) => item.link === "left_ankle_roll_link");
  const m3RightFoot = m3Ui.materials.find((item) => item.link === "right_ankle_roll_link");
  const m3Brand = m3Ui.materials.find((item) => item.link === "waist_yaw_link" && item.brandTextures === 1);
  check(`${profile.name}: M3 银灰材质与青色标志`, m3Ui.materials.length === 0 || (m3Base?.color === "e0e3e5" && m3Base?.roughness === .54 && m3Base?.metalness === .16 && m3Brand?.brandMap?.loaded), { m3Base, m3Brand });
  check(`${profile.name}: M3 黑色面罩与双脚灯带规则`, m3Ui.materials.length === 0 || (m3Head?.ruled && m3LeftFoot?.ruled && m3RightFoot?.ruled), { m3Head, m3LeftFoot, m3RightFoot });
  await capture(`${profile.name}-m3-product`);

  await evaluate(`(() => { const select = document.querySelector('#policy'); select.value = 'bridgeMotion'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`document.querySelector('#policy')?.value === 'bridgeMotion' && !document.querySelector('#start')?.disabled && !document.querySelector('#selectionLoader')?.hidden === false`, `${profile.name} M3 whole-body policy`, 90000).catch(() => {});
  await sleep(500);
  const bridgeMotion = await evaluate(`(() => ({
    policy: document.querySelector('#policy')?.value,
    startEnabled: !document.querySelector('#start')?.disabled,
    loaderHidden: document.querySelector('#selectionLoader')?.hidden,
    engineReady: document.querySelector('#engineState')?.classList.contains('ready'),
    engineText: document.querySelector('#engineState')?.textContent,
    errorToast: document.querySelector('#toast.error:not([hidden])')?.textContent || null,
    motionOptions: document.querySelector('#motionClip')?.options?.length || 0,
    motionChips: document.querySelectorAll('#motionList [data-motion]').length,
    motionHudVisible: !document.querySelector('#motionHud')?.hidden,
  }))()`);
  check(`${profile.name}: M3 全身动作策略加载`, bridgeMotion.policy === 'bridgeMotion' && bridgeMotion.startEnabled && bridgeMotion.loaderHidden && bridgeMotion.engineReady && !bridgeMotion.errorToast && bridgeMotion.motionOptions === 4 && bridgeMotion.motionChips === 4 && bridgeMotion.motionHudVisible, bridgeMotion);

  // 从 M3 返回 Roborigo，皮肤入口与原选择恢复；再切 M1，商品材质仍不串色。
  await selectRobot("origo");
  check(`${profile.name}: 返回 Roborigo 恢复入口`, await evaluate(`[...document.querySelectorAll('#panelTabs [data-lib="appearance"], #setupTabs [data-lib="appearance"]')].every((tab) => !tab.hidden && getComputedStyle(tab).display !== "none") && document.querySelectorAll('#appearanceCards [data-appearance]').length === 6`));
  await selectRobot("m1Edu");
  const m1Again = await evaluate(`(() => { const materials = window.__simulatorDebug?.robotAppearanceInfo?.() || []; return materials.length ? { base: materials.find((item) => item.link === 'base_link'), brand: materials.find((item) => item.link === 'base_link' && item.brandTextures === 1) } : null; })()`);
  check(`${profile.name}: 往返切换不串皮肤`, !m1Again || (m1Again.base?.ruled && m1Again.base?.ruleBase?.[0] > .13 && m1Again.base?.ruleBase?.[0] < .19 && m1Again.base?.roughness === .46 && m1Again.brand?.brandMap?.loaded), m1Again);
}

check("浏览器运行无异常", runtimeErrors.length === 0, runtimeErrors);
const summary = { checks, runtimeErrors, failed: checks.filter((item) => !item.pass).length };
await writeFile(new URL("summary.json", OUT), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ total: checks.length, failed: summary.failed, runtimeErrors, out: OUT.pathname }, null, 2));
ws.close();
