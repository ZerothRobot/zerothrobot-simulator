import { mkdir, writeFile } from "node:fs/promises";

const ORIGIN = process.env.CAPTURE_URL || "http://127.0.0.1:5173/";
const CDP = process.env.CAPTURE_CDP || "http://127.0.0.1:9222";
const OUT = new URL(process.env.CAPTURE_OUT || "../.screenshots/m1-refinements/", import.meta.url);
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
await send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: `${ORIGIN}?robot=m1Edu` });
await sleep(300);
await evaluate(`localStorage.setItem("zeroth-simulator-onboarding-v5", "done"); localStorage.setItem("origo-simulator-quality", "full"); localStorage.setItem("zeroth-sim-theme", "light"); localStorage.removeItem("zeroth-simulator-panel")`);
await send("Page.reload", { ignoreCache: true });
const started = Date.now();
let ready = false;
while (Date.now() - started < 60000) {
  ready = await evaluate(`Boolean(document.querySelector("#bootScreen")?.classList.contains("reveal") && !document.querySelector("#start")?.disabled)`).catch(() => false);
  if (ready) break;
  await sleep(250);
}
if (!ready) throw new Error("M1 did not become ready");
await evaluate(`document.querySelector("dialog[open]")?.close(); document.querySelector("#panelTabs [data-lib='scene']").click()`);
await sleep(150);
await evaluate(`document.querySelector("#libScene [data-scene-preset='flat']").click()`);
await sleep(500);
await evaluate(`document.querySelector("#reset").click(); if (document.querySelector("#start").textContent.includes("暂停")) document.querySelector("#start").click()`);
await sleep(300);
await evaluate(`(() => {
  const style = document.createElement('style');
  style.id = 'capture-clean-hud';
  style.textContent = '.top-bar,#robotRail,#hero,#dock,#setupDrawer,#setupTabs,#transport,.hud,#joysticks,#toast,#osd,.onboarding{visibility:hidden!important}';
  document.head.append(style);
})()`);

async function capture(name, camera) {
  await evaluate(`window.__simulatorDebug.setCamera(${JSON.stringify(camera)})`);
  await sleep(700);
  const shot = await send("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
  await writeFile(new URL(`${name}.png`, OUT), Buffer.from(shot.data, "base64"));
}
await capture("color-full", { position: [1.25, -.35, .72], target: [0, 0, .25], fov: 30 });
await capture("face-reflection", { position: [.72, -.1, .49], target: [0, 0, .35], fov: 23 });
await capture("chest-logo", { position: [.62, -.02, .4], target: [0, 0, .3], fov: 20 });
await capture("chest-angle", { position: [.55, -.38, .43], target: [0, 0, .3], fov: 21 });
await capture("front-full", { position: [1.35, 0, .58], target: [0, 0, .25], fov: 30 });

const materials = await evaluate(`window.__simulatorDebug.robotAppearanceInfo()`);
const head = materials.find((item) => item.link === "head_pitch_link");
const torso = materials.find((item) => item.link === "base_link");
const brands = materials.filter((item) => item.brandTextures === 1);
const checks = [
  { name: "M1石墨灰底色", pass: torso?.ruled && torso.ruleBase?.[0] > .13 && torso.ruleBase?.[0] < .19, details: torso },
  { name: "M1面罩局部反光", pass: JSON.stringify(head?.localFinish) === JSON.stringify([.15, .36, 1]), details: head },
  { name: "M1胸口网站青色标志", pass: brands.length === 1 && brands[0].brandMap?.loaded && brands[0].brandMap?.src?.endsWith("/brand/zeroth-mark-cyan.png"), details: brands },
  { name: "M1旧程序圆环已移除", pass: torso?.decals === 0, details: torso },
  { name: "无运行异常", pass: runtimeErrors.length === 0, details: runtimeErrors },
];
await writeFile(new URL("summary.json", OUT), JSON.stringify({ checks, runtimeErrors, failed: checks.filter((item) => !item.pass).length }, null, 2));
console.log(JSON.stringify({ checks, runtimeErrors }, null, 2));
ws.close();
if (checks.some((item) => !item.pass)) process.exitCode = 1;
