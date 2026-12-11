// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    自主演示：没人操作时机器人自己走一圈、换球衣，把"它能做什么"演出来。
 *    你只要碰一下画面、键盘或摇杆，演示立刻停手——演示不跟人抢方向盘。
 */

// 每个节拍 = 一句断言式说明 + 一个动作。走路类等它走到（或最多 7 s），其余固定停留。

import { tr } from "./i18n.js";

const BEATS = [
  { key: "walk", kicker: tr("01 · 速度跟踪"), caption: tr("双击地面，自主规划步态趋近目标。"), walk: [1.5, 0.4], hold: 1500 },
  { key: "turn", kicker: tr("02 · 地形适应"), caption: tr("斜坡、台阶与障碍，由同一套策略闭环控制。"), walk: [-0.8, 1.3], hold: 1500 },
  { key: "skin", kicker: tr("03 · 外观材质"), caption: tr("六套球衣实时切换，动力学参数保持一致。"), skin: true, hold: 2400 },
  { key: "you", kicker: tr("04 · 自由交互"), caption: tr("拖拽机身或双击地面，随时测试抗扰与响应。"), hold: 3200 },
];

export function createDemo(api) {
  const bar = document.querySelector("#demoBar");
  const kicker = bar?.querySelector("#demoKicker");
  const caption = bar?.querySelector("#demoCaption");
  const stopButton = bar?.querySelector("#demoStop");
  let timer = null;
  let beat = 0;
  let running = false;
  let onStopped = null;

  const paint = () => {
    const current = BEATS[beat];
    if (kicker) kicker.textContent = current.kicker;
    if (caption) caption.textContent = current.caption;
  };

  const stop = (reason = "stop") => {
    if (!running) return;
    running = false;
    clearTimeout(timer);
    timer = null;
    if (bar) bar.hidden = true;
    document.documentElement.classList.remove("demo-running");
    try { api.clearWalk?.(); } catch { /* 演示收尾不该因为清目标失败而抛错 */ }
    const callback = onStopped;
    onStopped = null;
    callback?.(reason);
  };

  const advance = () => {
    if (!running) return;
    if (beat >= BEATS.length - 1) { stop("done"); return; }
    beat += 1;
    paint();
    run();
  };

  const run = () => {
    const current = BEATS[beat];
    try {
      if (current.walk) api.walkTo(current.walk[0], current.walk[1]);
      if (current.skin) api.nextSkin();
    } catch {
      stop("error");
      return;
    }
    if (!current.walk) { timer = setTimeout(advance, current.hold); return; }
    // 走路类：先给它 0.9 s 起步，然后每 0.4 s 看一眼目标还在不在；到了或者 7 s 兜底就翻页。
    let waited = 900;
    const tick = () => {
      if (!running) return;
      if (!api.walking() || waited > 7000) { timer = setTimeout(advance, current.hold); return; }
      waited += 400;
      timer = setTimeout(tick, 400);
    };
    timer = setTimeout(tick, 900);
  };

  const start = ({ onStopped: callback } = {}) => {
    if (running || !api.ready()) return false;
    running = true;
    beat = 0;
    onStopped = callback || null;
    if (bar) bar.hidden = false;
    document.documentElement.classList.add("demo-running");
    paint();
    run();
    return true;
  };

  // 任何输入都是"我来"：指针、滚轮、键盘。演示条自己的按钮除外。
  const interrupt = (event) => {
    if (!running) return;
    if (event?.target?.closest?.("#demoBar")) return;
    stop("input");
  };
  window.addEventListener("pointerdown", interrupt, true);
  window.addEventListener("wheel", interrupt, { capture: true, passive: true });
  window.addEventListener("keydown", interrupt, true);
  stopButton?.addEventListener("click", () => stop("button"));

  return {
    start,
    stop,
    get running() { return running; },
  };
}
