import { writeFile } from "node:fs/promises";
import { openBrowserSession } from "./lib/browser-harness.mjs";

const ORIGIN = process.env.CAPTURE_URL || "http://127.0.0.1:5173/";
const CDP = process.env.CAPTURE_CDP || "http://127.0.0.1:9222";
const OUT = new URL(process.env.CAPTURE_OUT || "../.screenshots/m3-refinements/", import.meta.url);
const browser = await openBrowserSession({ cdp: CDP, outDir: OUT });
const { send, evaluate, runtimeErrors, sleep } = browser;
await send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false });
const targetUrl = new URL(ORIGIN);
targetUrl.searchParams.set("robot", "bridge");
await send("Page.navigate", { url: targetUrl.href });
await sleep(300);
await evaluate(`localStorage.setItem("zeroth-simulator-onboarding-v5", "done"); localStorage.setItem("origo-simulator-quality", "full"); localStorage.setItem("zeroth-sim-theme", "light"); localStorage.removeItem("zeroth-simulator-panel")`);
if (process.env.CAPTURE_CLEAR_CACHE === "1") await evaluate(`caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))))`);
await send("Page.reload", { ignoreCache: true });
const started = Date.now();
let ready = false;
while (Date.now() - started < 60000) {
  ready = await evaluate(`Boolean(document.querySelector("#bootScreen")?.classList.contains("reveal") && !document.querySelector("#start")?.disabled)`).catch(() => false);
  if (ready) break;
  await sleep(250);
}
if (!ready) throw new Error("Bridge did not become ready");
await evaluate(`document.querySelector("dialog[open]")?.close(); document.querySelector("#panelTabs [data-lib='scene']").click()`);
await sleep(150);
await evaluate(`document.querySelector("#libScene [data-scene-preset='flat']").click()`);
await sleep(500);
await evaluate(`document.querySelector("#reset").click(); if (document.querySelector("#start").textContent.includes("暂停")) document.querySelector("#start").click()`);
await sleep(300);
// 材质对照图只隐藏 HUD，不修改机器人、灯光或场景。
await evaluate(`(() => {
  const style = document.createElement('style');
  style.id = 'capture-clean-hud';
  style.textContent = '.top-bar,#robotRail,#hero,#dock,#setupDrawer,#setupTabs,#transport,.hud,#joysticks,#osd,.onboarding{visibility:hidden!important}';
  document.head.append(style);
})()`);

async function capture(name, camera) {
  await evaluate(`window.__simulatorDebug.setCamera(${JSON.stringify(camera)})`);
  await sleep(700);
  const shot = await send("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
  await writeFile(new URL(`${name}.png`, OUT), Buffer.from(shot.data, "base64"));
}
await capture("head-boundary", { position: [1.05, -.55, .94], target: [0, 0, .72], fov: 25 });
await capture("head-reflection", { position: [1.15, -.12, .86], target: [0, 0, .72], fov: 23 });
await capture("chest-logo", { position: [1.05, -.04, .73], target: [0, 0, .49], fov: 22 });
await capture("chest-angle", { position: [.95, -.55, .70], target: [0, 0, .52], fov: 23 });
await capture("hands", { position: [1.45, -.45, .88], target: [0, 0, .47], fov: 28 });
await capture("front-full", { position: [2.25, -.12, 1.08], target: [0, 0, .46], fov: 30 });

const materials = await evaluate(`window.__simulatorDebug.robotAppearanceInfo()`);
const head = materials.find((item) => item.link === "head_link");
const leftHand = materials.find((item) => item.link === "left_elbow_pitch_link");
const rightHand = materials.find((item) => item.link === "right_elbow_pitch_link");
const brands = materials.filter((item) => item.link === "waist_yaw_link" && item.brandTextures === 1);
const checks = [
  { name: "面罩局部反光", pass: JSON.stringify(head?.localFinish) === JSON.stringify([.16, .32, 1]), details: head },
  { name: "左手黑色局部反光", pass: JSON.stringify(leftHand?.localFinish) === JSON.stringify([.24, .22, 1]), details: leftHand },
  { name: "右手黑色局部反光", pass: JSON.stringify(rightHand?.localFinish) === JSON.stringify([.24, .22, 1]), details: rightHand },
  { name: "Bridge胸口网站青色标志", pass: brands.length === 1 && brands[0].brandMap?.loaded && brands[0].brandMap?.src?.endsWith("/brand/zeroth-mark-cyan.png"), details: brands },
  { name: "无运行异常", pass: runtimeErrors.length === 0, details: runtimeErrors },
];
await writeFile(new URL("summary.json", OUT), JSON.stringify({ checks, runtimeErrors, failed: checks.filter((item) => !item.pass).length }, null, 2));
console.log(JSON.stringify({ checks, runtimeErrors }, null, 2));
await browser.close();
if (checks.some((item) => !item.pass)) process.exitCode = 1;
