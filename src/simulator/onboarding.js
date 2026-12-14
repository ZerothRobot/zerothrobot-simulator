// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    首次访问引导：不再念六段说明书，而是给五件能立刻上手的事——你做出来，它自动翻页。
 *    目标在面板/摇杆上时用聚光把别处压暗；动作发生在舞台上的任务不画任何框，别挡着人操作。
 */


import { tr } from "./i18n.js";

const STORAGE_KEY = "zeroth-simulator-onboarding-v5";

// 对勾用内联 SVG：像素体里没有 ✓（会掉回平滑的兜底字体），图标与 HUD 同一套描边风格。
const CHECK_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

// box 缺省 = 动作在舞台上：不聚光、不描边，卡片只负责说一句话。
// panelTab：桌面端面板一次只显示一页签，框要画在可见节点上，所以先切过去。
const MISSIONS = [
  {
    key: "camera",
    title: tr("调整视角"),
    description: tr("空白处左键拖动旋转视角，滚轮缩放。"),
    touchDescription: tr("单指拖动旋转视角，双指缩放或平移。"),
    done: tr("视角已调整"),
  },
  {
    key: "walk",
    title: tr("指定落点"),
    description: tr("双击地面设定目标点，机器人自主行进。按 Esc 取消。"),
    touchDescription: tr("长按地面半秒设定目标点，机器人自主行进。"),
    done: tr("已抵达落点"),
  },
  {
    key: "control",
    panelTab: "control",
    box: "#libControl",
    mobileBox: "#leftJoystick",
    title: tr("手动接管"),
    description: tr("WASD 移动，Q/E 转向，支持手柄。速度上限见右侧「控制」。"),
    // 窄屏布局下面板在底部页签栏，不在右侧：文案跟着布局走，别让用户去找不存在的位置。
    narrowDescription: tr("WASD 移动，Q/E 转向，支持手柄。速度上限见底部「控制」页签。"),
    touchDescription: tr("左摇杆移动，右摇杆转向。推动摇杆即切入手动接管。"),
    done: tr("已切入手动"),
  },
  {
    key: "skin",
    panelTab: "appearance",
    box: "#appearanceCards",
    mobileBox: "#setupTabs",
    title: tr("切换球衣"),
    description: tr("在右侧「外观」任选一套材质，即时生效，不影响物理参数。"),
    narrowDescription: tr("在底部「外观」页签任选一套材质，即时生效，不影响物理参数。"),
    touchDescription: tr("在底部「外观」页签任选一套材质，即时生效。"),
    done: tr("材质已更新"),
  },
  {
    key: "goal",
    title: tr("带球射门"),
    description: tr("双击球前地面引导带球推进，进球后比分加一并自动复位。"),
    touchDescription: tr("长按球前地面引导带球推进，进球后比分加一。"),
    done: tr("射门得分"),
  },
];

function wasCompleted() {
  try { return localStorage.getItem(STORAGE_KEY) === "done"; }
  catch { return false; }
}

function saveCompletion() {
  try { localStorage.setItem(STORAGE_KEY, "done"); }
  catch { /* 隐私浏览模式下仍可在当前会话中使用引导。 */ }
}

export function createOnboarding({ getDemo } = {}) {
  const panel = document.querySelector("#onboarding");
  const ringLayer = document.querySelector("#guideRings");
  const spot = document.querySelector("#guideSpot");
  const scene = document.querySelector("#scene");
  if (!panel) return { startIfFirstVisit() {}, open() {}, close() {}, dismiss() {}, startDemo() {} };
  const touch = matchMedia("(pointer: coarse)").matches;
  const title = panel.querySelector("#guideTitle");
  const description = panel.querySelector("#guideDescription");
  const stepLabel = panel.querySelector("#guideStep");
  const dots = [...panel.querySelectorAll(".guide-progress i")];
  const welcomeActions = panel.querySelector(".guide-actions");
  const footer = panel.querySelector(".guide-footer");
  const nextButton = panel.querySelector("#guideNext");
  const previousButton = panel.querySelector("#guidePrevious");
  // current = -1 是欢迎卡（两条路：跟着做 / 先看它自己走）。
  let current = -1;
  let activeTargets = [];
  let previousFocus = null;
  let locked = false;

  const clearTarget = () => {
    activeTargets.forEach((target) => target.classList.remove("guide-target-active"));
    activeTargets = [];
    if (ringLayer) {
      ringLayer.replaceChildren();
      ringLayer.hidden = true;
    }
    if (spot) spot.hidden = true;
  };

  const targetRect = (target) => {
    const list = [target.getBoundingClientRect(), ...[...target.children].map((child) => child.getBoundingClientRect())]
      .filter((rect) => rect.width > 0 && rect.height > 0);
    if (!list.length) return null;
    const rect = {
      left: Math.min(...list.map((r) => r.left)),
      top: Math.min(...list.map((r) => r.top)),
      right: Math.max(...list.map((r) => r.right)),
      bottom: Math.max(...list.map((r) => r.bottom)),
    };
    rect.width = rect.right - rect.left;
    rect.height = rect.bottom - rect.top;
    return rect.width < 4 || rect.height < 4 ? null : rect;
  };

  // 桌面端卡片站在机型轨下面：CSS 里的 top 只是 328px 兜底，机型一多轨就变高、卡片会压住轨。
  // 这里按机型轨的实测底边回写 --guide-top（移动端轨是 display:none，rect 为 0，不动）。
  function syncGuideTop() {
    const rail = document.getElementById("robotRail");
    const bottom = rail?.getBoundingClientRect().bottom ?? 0;
    if (bottom > 0) panel.style.setProperty("--guide-top", `${Math.round(bottom + 18)}px`);
  }

  // 描边 + 聚光都画在覆盖层上：dock / 摇杆这类贴着视口边缘的元素，outline 会被推到屏幕外。
  function drawSpot() {
    if (!ringLayer) return;
    ringLayer.replaceChildren();
    const rings = [];
    const rects = [];
    for (const target of activeTargets) {
      const rect = targetRect(target);
      if (!rect) continue;
      const inset = 4;
      const ring = document.createElement("i");
      ring.className = "guide-ring";
      ring.style.left = `${Math.max(0, rect.left + inset)}px`;
      ring.style.top = `${Math.max(0, rect.top + inset)}px`;
      ring.style.width = `${Math.max(0, rect.width - inset * 2)}px`;
      ring.style.height = `${Math.max(0, rect.height - inset * 2)}px`;
      rings.push(ring);
      rects.push(rect);
    }
    ringLayer.append(...rings);
    ringLayer.hidden = rings.length === 0;
    if (!spot) return;
    // 聚光 = 四块压暗矩形围出目标（比 clip-path 稳，也不用管圆角）。
    const pads = spot.querySelectorAll("i");
    if (!rects.length || pads.length < 4) { spot.hidden = true; return; }
    const bounds = {
      left: Math.min(...rects.map((r) => r.left)) - 10,
      top: Math.min(...rects.map((r) => r.top)) - 10,
      right: Math.max(...rects.map((r) => r.right)) + 10,
      bottom: Math.max(...rects.map((r) => r.bottom)) + 10,
    };
    const width = window.innerWidth;
    const height = window.innerHeight;
    const place = (node, left, top, w, h) => {
      node.style.left = `${left}px`;
      node.style.top = `${top}px`;
      node.style.width = `${Math.max(0, w)}px`;
      node.style.height = `${Math.max(0, h)}px`;
    };
    place(pads[0], 0, 0, width, bounds.top);
    place(pads[1], 0, bounds.bottom, width, height - bounds.bottom);
    place(pads[2], 0, bounds.top, bounds.left, bounds.bottom - bounds.top);
    place(pads[3], bounds.right, bounds.top, width - bounds.right, bounds.bottom - bounds.top);
    spot.hidden = false;
  };

  const render = () => {
    clearTarget();
    locked = false;
    panel.dataset.done = "";
    panel.dataset.step = current < 0 ? "welcome" : MISSIONS[current].key;
    syncGuideTop();
    if (welcomeActions) welcomeActions.hidden = current >= 0;
    if (footer) footer.hidden = current < 0;
    if (current < 0) {
      title.textContent = tr("实时物理仿真");
      description.textContent = tr("浏览器本地解算动力学与步态策略。完成五项基础交互，或先看机器人自主巡场。");
      stepLabel.textContent = tr("引导");
      dots.forEach((dot) => dot.classList.remove("active"));
      panel.hidden = false;
      scene?.classList.add("onboarding-open");
      announceLayout();
      panel.querySelector("#guideStart")?.focus();
      return;
    }
    const mission = MISSIONS[current];
    const narrow = window.matchMedia("(max-width: 979px)").matches;
    // 需要某一页签的步骤先切页签（桌面端面板一次只显示一页签），否则聚光会画在隐藏节点上。
    if (mission.panelTab && !narrow) {
      document.dispatchEvent(new CustomEvent("onboarding:panel", { detail: mission.panelTab }));
    }
    const selector = (narrow && mission.mobileBox) || mission.box;
    if (selector) {
      activeTargets = [...document.querySelectorAll(selector)];
      if (!activeTargets.some((node) => node.getBoundingClientRect().width > 0)) activeTargets = [];
    }
    drawSpot();
    // 布局是异步稳定的（dock/tabs 高度回写 CSS 变量、抽屉重排），描边要等一帧再补一次。
    requestAnimationFrame(drawSpot);
    clearTimeout(render.redrawTimer);
    render.redrawTimer = setTimeout(drawSpot, 260);
    title.textContent = mission.title;
    description.textContent = (touch && mission.touchDescription) || (narrow && mission.narrowDescription) || mission.description;
    stepLabel.textContent = tr("任务 {0} / {1}", String(current + 1).padStart(2, "0"), String(MISSIONS.length).padStart(2, "0"));
    dots.forEach((dot, index) => dot.classList.toggle("active", index <= current));
    previousButton.hidden = current === 0;
    nextButton.innerHTML = current === MISSIONS.length - 1
      ? `${tr("完成")} <span aria-hidden="true">${CHECK_ICON}</span>`
      : tr("下一步 <span aria-hidden=\"true\">→</span>");
    panel.hidden = false;
    scene?.classList.add("onboarding-open");
    announceLayout();
    nextButton.focus();
  };

  // 卡片显隐会影响移动端的可用高度：main.js 用这个事件把机器人挪到卡片下面（矮竖屏尤其需要）。
  const announceLayout = () => {
    document.dispatchEvent(new CustomEvent("onboarding:layout", {
      detail: { open: !panel.hidden, height: panel.hidden ? 0 : panel.offsetHeight },
    }));
  };

  const close = (completed = true, { skipped = false } = {}) => {
    panel.hidden = true;
    scene?.classList.remove("onboarding-open");
    clearTarget();
    if (completed) saveCompletion();
    if (completed && !skipped) document.dispatchEvent(new CustomEvent("onboarding:finish"));
    announceLayout();
    previousFocus?.focus?.();
    previousFocus = null;
  };

  const go = (index) => {
    current = Math.max(-1, Math.min(MISSIONS.length - 1, index));
    render();
  };

  // 做对了：先把"完成"打出来，1.1 s 后自己翻页；这 1.1 s 里不接受第二次触发。
  const complete = () => {
    if (locked || panel.hidden || current < 0) return;
    locked = true;
    panel.dataset.done = "true";
    const check = document.createElement("span");
    check.setAttribute("aria-hidden", "true");
    check.innerHTML = CHECK_ICON;
    stepLabel.replaceChildren(check, ` ${MISSIONS[current].done}`);
    clearTimeout(complete.timer);
    complete.timer = setTimeout(() => {
      panel.dataset.done = "";
      if (current >= MISSIONS.length - 1) close();
      else go(current + 1);
    }, 1100);
  };

  const open = ({ force = false } = {}) => {
    if (!force && wasCompleted()) return false;
    previousFocus = document.activeElement;
    go(-1);
    return true;
  };

  const startDemo = () => {
    const demo = getDemo?.();
    if (!demo?.start) return false;
    panel.hidden = true;
    scene?.classList.remove("onboarding-open");
    clearTarget();
    announceLayout();
    const started = demo.start({
      onStopped: (reason) => {
        // 演示自然放完 → 直接进任务一；被人打断/点按钮 → 把控制权还回去就行。
        if (reason === "done") { current = 0; render(); }
      },
    });
    if (!started) { go(0); return false; }
    return true;
  };

  // 输入归类成"做了哪件事"，当前任务匹配就自动完成。
  // 监听挂在 window 捕获阶段：应用自己在画布上 stopPropagation（拖机器人、拖球）也拦不住这里的判定。
  const inStage = (node) => Boolean(node?.closest?.(".scene-canvas, #trackerViewport")) && !node?.closest?.("#onboarding, #demoBar");
  let dragStart = null;
  let pressTimer = null;
  const done = (key) => { if (MISSIONS[current]?.key === key) complete(); };
  window.addEventListener("pointerdown", (event) => {
    if (panel.hidden || !inStage(event.target)) return;
    dragStart = { x: event.clientX, y: event.clientY };
    clearTimeout(pressTimer);
    // 触屏没有双击：按住半秒就算"下目标"。
    if (event.pointerType === "touch") pressTimer = setTimeout(() => done("walk"), 520);
  }, true);
  window.addEventListener("pointermove", (event) => {
    if (dragStart && Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y) > 28) done("camera");
  }, true);
  const endPress = () => { dragStart = null; clearTimeout(pressTimer); };
  window.addEventListener("pointerup", endPress, true);
  window.addEventListener("pointercancel", endPress, true);
  window.addEventListener("wheel", (event) => { if (inStage(event.target)) done("camera"); }, { capture: true, passive: true });
  window.addEventListener("dblclick", (event) => { if (inStage(event.target)) done("walk"); }, true);
  window.addEventListener("keydown", (event) => {
    if (panel.hidden || event.metaKey || event.ctrlKey || event.altKey) return;
    if (/^(w|a|s|d|q|e)$/i.test(event.key) || event.key.startsWith("Arrow")) done("control");
  });
  document.addEventListener("pointerdown", (event) => {
    if (panel.hidden) return;
    if (event.target.closest?.("#leftJoystick, #rightJoystick")) done("control");
    if (event.target.closest?.("#appearanceCards .cardlet")) done("skin");
  });
  const goals = document.querySelector("#scoreValue");
  if (goals) new MutationObserver(() => { if (Number(goals.textContent) > 0) done("goal"); }).observe(goals, { childList: true, characterData: true, subtree: true });

  document.addEventListener("keydown", (event) => {
    if (panel.hidden) return;
    if (event.key === "Escape") { close(true, { skipped: true }); return; }
    if (current < 0) return;
    if (event.key === "ArrowRight" || event.key === "Enter") { nextButton.click(); event.preventDefault(); return; }
    if (event.key === "ArrowLeft") { previousButton.click(); event.preventDefault(); }
  });
  panel.querySelector("#guideClose").addEventListener("click", () => close(true, { skipped: true }));
  panel.querySelector("#guideSkip").addEventListener("click", () => close(true, { skipped: true }));
  panel.querySelector("#guideStart")?.addEventListener("click", () => go(0));
  panel.querySelector("#guideDemo")?.addEventListener("click", startDemo);
  previousButton.addEventListener("click", () => { if (current > 0) go(current - 1); });
  nextButton.addEventListener("click", () => {
    if (current === MISSIONS.length - 1) close();
    else go(current + 1);
  });
  // 窗口尺寸变化、dock/摇杆高度回写后，描边要跟着重算，否则会停在旧位置
  const redraw = () => { if (!panel.hidden) { syncGuideTop(); drawSpot(); } };
  window.addEventListener("resize", redraw);
  window.addEventListener("orientationchange", () => setTimeout(redraw, 200));

  return {
    startIfFirstVisit: () => open(),
    open: () => open({ force: true }),
    close: () => close(),
    // 别的功能要腾出舞台时用它：记为已看过，但不弹"五步都做完了"的收尾提示。
    dismiss: () => close(true, { skipped: true }),
    startDemo,
  };
}
