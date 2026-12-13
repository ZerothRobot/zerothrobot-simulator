// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    为每套外观生成卡片缩略图 `public/previews/<id>.png`。
 *    走 scripts/preview-frame.html 这个专用取景页：只有机器人 + 固定机位 + 固定构图，
 *    没有 HUD、没有网格地面、不跟窗口大小漂，所以每次生成的结果一致。
 *
 * 用法：
 *    1. npm run dev -- --port 5199 --host 127.0.0.1
 *    2. chrome --headless=new --remote-debugging-port=9222 \
 *         --use-gl=swiftshader --enable-unsafe-swiftshader
 *    3. node scripts/preview-shots.mjs                  # 全部皮肤
 *       node scripts/preview-shots.mjs --skin chijin    # 只刷一套
 *       node scripts/preview-shots.mjs --view full      # 出全身构图
 *
 * 说明：
 *    依赖本机 Chrome，不属于 npm test；产物尺寸与格式由 tests/previews.test.mjs 守。
 */

import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { openBrowserSession } from "./lib/browser-harness.mjs";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const value = process.argv[index];
  if (!value.startsWith("--")) continue;
  const next = process.argv[index + 1];
  args.set(value.slice(2), next && !next.startsWith("--") ? next : "true");
}

const CDP = args.get("cdp") || "http://127.0.0.1:9222";
const ORIGIN = args.get("origin") || "http://127.0.0.1:5199";
const OUT = args.get("out") || "public/previews";
const WIDTH = Number(args.get("width") || 360);
const HEIGHT = Number(args.get("height") || Math.round(WIDTH / 0.69)); // 默认宽高比 0.69，保持卡片竖版
const VIEW = args.get("view") || "full";
const ROBOT = args.get("robot") || null; // 指定则只出这一台，输出到 <out>/<robot>/
const ONLY = args.get("skin") || null;
const DPR = Number(args.get("dpr") || 3);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const manifest = JSON.parse(readFileSync(new URL("../src/simulator/appearances.json", import.meta.url), "utf8"));

const browser = await openBrowserSession({ cdp: CDP, outDir: OUT });
const cdp = { errors: browser.runtimeErrors, close: browser.close };
const send = browser.send;
const evaluate = (_send, expression) => browser.evaluate(expression);
// 画布尺寸就是出图比例：2:1。DPR 3 先超采样，截图时再缩到目标宽度。
// 取景页画布尺寸跟视口一致，所以竖版出图就把视口也设成竖的。
await send("Emulation.setDeviceMetricsOverride", { width: Math.round(WIDTH / DPR), height: Math.round(HEIGHT / DPR), deviceScaleFactor: DPR, mobile: false });
const ROBOTS = ROBOT ? [ROBOT] : ["origo"];
await send("Page.navigate", { url: `${ORIGIN}/scripts/preview-frame.html?view=${VIEW}&robot=${ROBOTS[0]}` });

const started = Date.now();
while (Date.now() - started < 60000) {
  const ready = await evaluate(send, `Boolean(window.__preview?.state?.ready)`).catch(() => false);
  if (ready) break;
  await sleep(250);
}

const skins = ONLY ? manifest.skins.filter((skin) => skin.id === ONLY) : manifest.skins;
if (!skins.length) throw new Error(`清单里没有这套皮肤：${ONLY}`);
const canvasBox = await evaluate(send, `(() => {
  const canvas = document.querySelector("#stage canvas");
  const rect = canvas.getBoundingClientRect();
  return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
})()`);
if (canvasBox.height <= canvasBox.width) {
  throw new Error(`取景画布不是竖版：${canvasBox.width}x${canvasBox.height}`);
}

const report = [];
for (const skin of skins) {
  const framed = await evaluate(send, `(() => {
    const { state, apply } = window.__preview;
    const id = apply(${JSON.stringify(skin.id)});
    return { id, framing: state.framing };
  })()`);
  await sleep(350); // 让渲染循环把这一帧画完
  const clip = { ...canvasBox, scale: WIDTH / (canvasBox.width * DPR) };
  const { data } = await send("Page.captureScreenshot", { format: "png", clip });
  const dir = `${OUT}/${ROBOTS[0]}`;
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/${skin.id}.png`, Buffer.from(data, "base64"));
  report.push({
    id: framed.id,
    span: +framed.framing.span.toFixed(3),
    distance: +framed.framing.distance.toFixed(3),
    camera: framed.framing.camera.map((value) => +value.toFixed(3)),
  });
  console.log(`${skin.id} -> ${OUT}/${ROBOTS[0]}/${skin.id}.png  ${WIDTH}x${HEIGHT}`);
}

if (cdp.errors.length) console.warn("页面报错：", cdp.errors.slice(0, 3));
await cdp.close();
console.log(JSON.stringify({ view: VIEW, count: report.length, sample: report[0] }, null, 1));
