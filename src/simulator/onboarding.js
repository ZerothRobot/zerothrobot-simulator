// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    提供首次访问引导、步骤导航、跳过和再次查看功能。
 */

const STORAGE_KEY = "zeroth-simulator-onboarding-v3";
const STEPS = [
  {
    target: "viewport",
    box: ".scene-canvas",
    side: "bottom-left",
    title: "画面可以调整",
    description: "拖动空白处转镜头，滚轮缩放，按住中键平移。",
    touchDescription: "单指转动、双指缩放或平移。",
  },
  {
    target: "selectors",
    box: "#topSelectors",
    side: "bottom-left",
    title: "先选机型，再选动作",
    description: "机型有 Roborigo、Bridge、M1 EDU。动作选「速度跟踪」由你遥控方向；选「全身动作跟踪」就按参考动作走一遍。",
  },
  {
    target: "viewport",
    box: ".scene-canvas",
    side: "bottom-center",
    title: "双击地面，让它走过去",
    description: "双击哪里就往哪里走，斜坡、台阶、障碍都能走。落点会出现指示环，按 Esc 取消。",
    touchDescription: "长按地面半秒下目标，斜坡、台阶、障碍都能走。",
  },
  {
    target: "controller",
    box: "#libControl",
    // 窄屏没有 dock：控制库变成底部 tab，真正能操作的是虚拟摇杆
    mobileBox: "#leftJoystick",
    side: "top-left",
    title: "随时接管",
    description: "WASD 走，Q/E 转身，也能接 Xbox 手柄。「控制」里调速度上限，下面实时显示实际速度。",
    touchDescription: "左摇杆前后左右，右摇杆转身，也能接实体手柄。手一推，自动行走立刻停。",
  },
  {
    target: "tools",
    box: "[data-scene-preset=\"football\"]",
    side: "top-left",
    title: "足球场可以上手玩",
    description: "拖动足球能把它挪到任意位置；把球踢进任一侧球门，比分加一并自动复位（机器人、球、计时、里程全部清零）。左下角还能调外观，换球衣看不同配色。",
    touchDescription: "手指按住足球拖动即可挪球；踢进球门同样会自动复位并加分。",
  },
  {
    target: "tools",
    box: "#dock",
    // 这一步讲"四栏 + 右上三个图标"，两处都要框出来
    extraBoxes: [".hud-tr"],
    // 窄屏 dock 隐藏，四个库由底部 tabs 切换
    mobileBox: "#setupTabs",
    mobileExtraBoxes: [".hud-tr"],
    title: "四栏加三个图标",
    description: "底部四栏管配色、地形、速度和曲线；右上是重新取景、截图、全屏。想重看，点顶栏「操作说明」。",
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

export function createOnboarding() {
  const panel = document.querySelector("#onboarding");
  const ringLayer = document.querySelector("#guideRings");
  const scene = document.querySelector("#scene");
  if (!panel) return { startIfFirstVisit() {}, open() {}, close() {} };
  const touch = matchMedia("(pointer: coarse)").matches;
  const title = panel.querySelector("#guideTitle");
  const description = panel.querySelector("#guideDescription");
  const stepLabel = panel.querySelector("#guideStep");
  const dots = [...panel.querySelectorAll(".guide-progress i")];
  let current = 0;
  let activeTargets = [];
  let previousFocus = null;

  const clearTarget = () => {
    activeTargets.forEach((target) => target.classList.remove("guide-target-active"));
    activeTargets = [];
    if (ringLayer) {
      ringLayer.replaceChildren();
      ringLayer.hidden = true;
    }
  };

  // 描边画在覆盖层上，而不是给元素加 outline：dock / 摇杆这类贴着视口边缘的元素，
  // outline-offset 会把描边推到屏幕外，看起来像"框没画全"。
  function drawRings() {
    if (!ringLayer) return;
    ringLayer.replaceChildren();
    const rings = [];
    for (const target of activeTargets) {
      const list = [target.getBoundingClientRect(), ...[...target.children].map((child) => child.getBoundingClientRect())]
        .filter((r) => r.width > 0 && r.height > 0);
      if (!list.length) continue;
      const rect = {
        left: Math.min(...list.map((r) => r.left)),
        top: Math.min(...list.map((r) => r.top)),
        right: Math.max(...list.map((r) => r.right)),
        bottom: Math.max(...list.map((r) => r.bottom)),
      };
      rect.width = rect.right - rect.left;
      rect.height = rect.bottom - rect.top;
      if (rect.width < 4 || rect.height < 4) continue;
      // 整块画布这种大目标往里收 10px（别贴着屏幕边），其余收 4px。
      // 注意不能只看宽度：底部 tabs 是"整宽但只有 33px 高"，按宽度收 10px 会缩成一条线。
      const huge = rect.width > window.innerWidth * 0.9 && rect.height > window.innerHeight * 0.6;
      const inset = huge ? 10 : 4;
      const ring = document.createElement("i");
      ring.className = "guide-ring";
      ring.style.left = `${Math.max(0, rect.left + inset)}px`;
      ring.style.top = `${Math.max(0, rect.top + inset)}px`;
      ring.style.width = `${Math.max(0, rect.width - inset * 2)}px`;
      ring.style.height = `${Math.max(0, rect.height - inset * 2)}px`;
      rings.push(ring);
    }
    ringLayer.append(...rings);
    ringLayer.hidden = rings.length === 0;
  }

  // 位置由每一步的 side 手工指定（bottom-left / bottom-center / top-left），
  // 不让算法自动翻转：自动判断在有台阶、dock 收起等情况下会把气泡放到遮住目标的位置。
  function positionPanel(target, step) {
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    panel.style.width = `${Math.min(440, window.innerWidth - 32)}px`;
    if (matchMedia("(max-width: 820px)").matches) {
      panel.style.top = ""; panel.style.left = ""; panel.style.right = ""; panel.style.bottom = "";
      panel.dataset.arrow = "";
      return;
    }
    const rect = target?.getBoundingClientRect();
    const side = step?.side || "bottom-left";
    const gap = 18;
    if (side === "bottom-center") {
      panel.style.top = `${Math.max(12, window.innerHeight - panel.offsetHeight - 104)}px`;
      panel.style.left = `${Math.max(12, (window.innerWidth - panel.offsetWidth) / 2)}px`;
      panel.dataset.arrow = "up";
      return;
    }
    if (side === "top-left") {
      panel.style.top = `${Math.max(12, (rect?.top ?? window.innerHeight * .5) - panel.offsetHeight - gap)}px`;
      panel.style.left = `${Math.max(12, rect?.left ?? 24)}px`;
      panel.dataset.arrow = "up";
      return;
    }
    panel.style.top = `${Math.max(12, (rect?.bottom ?? 0) + gap)}px`;
    panel.style.left = `${Math.max(12, rect?.left ?? 24)}px`;
    panel.dataset.arrow = "down";
  }
  const render = () => {
    const step = STEPS[current];
    clearTarget();
    const narrow = window.matchMedia("(max-width: 979px)").matches;
    const box = (narrow && step.mobileBox) || step.box;
    const extra = (narrow ? step.mobileExtraBoxes : step.extraBoxes) || [];
    const selectors = [box, ...extra].filter(Boolean);
    activeTargets = selectors.flatMap((selector) => [...document.querySelectorAll(selector)]);
    // 兜底：目标不可见（尺寸为 0）时退回按 data-guide-target 找，避免高亮画在隐藏节点上
    if (!activeTargets.some((node) => node.getBoundingClientRect().width > 0)) {
      activeTargets = [...document.querySelectorAll(`[data-guide-target="${step.target}"]`)];
    }
    drawRings();
    // 布局是异步稳定的（dock/tabs 高度回写 CSS 变量、抽屉重排），描边要等一帧再补一次，
    // 否则窄屏上会出现"只框了一条细线"。
    requestAnimationFrame(drawRings);
    clearTimeout(render.redrawTimer);
    render.redrawTimer = setTimeout(drawRings, 260);
    title.textContent = step.title;
    description.textContent = touch && step.touchDescription ? step.touchDescription : step.description;
    stepLabel.textContent = `上手 · ${current + 1} / ${STEPS.length}`;
    dots.forEach((dot, index) => dot.classList.toggle("active", index <= current));
    panel.querySelector("#guidePrevious").hidden = current === 0;
    panel.querySelector("#guideNext").innerHTML = current === STEPS.length - 1 ? "完成 <span aria-hidden=\"true\">✓</span>" : "下一步 <span aria-hidden=\"true\">→</span>";
    // 面板固定在右下角，不再随步骤移动：移动会让界面跳动，也会挡住它指向的区域。
  };

  const close = (completed = true, { skipped = false } = {}) => {
    panel.hidden = true;
    scene?.classList.remove("onboarding-open");
    clearTarget();
    if (completed) saveCompletion();
    // 正常走完（而不是跳过）时，告诉用户以后从哪里再看一次。
    if (completed && !skipped) document.dispatchEvent(new CustomEvent("onboarding:finish"));
    previousFocus?.focus?.();
    previousFocus = null;
  };

  const open = ({ force = false } = {}) => {
    if (!force && wasCompleted()) return false;
    previousFocus = document.activeElement;
    current = 0;
    render();
    panel.hidden = false;
    scene?.classList.add("onboarding-open");
    panel.querySelector("#guideNext").focus();
    return true;
  };

  document.addEventListener("keydown", (event) => {
    if (panel.hidden) return;
    if (event.key === "Escape") { close(true, { skipped: true }); return; }
    if (event.key === "ArrowRight" || event.key === "Enter") { panel.querySelector("#guideNext").click(); event.preventDefault(); return; }
    if (event.key === "ArrowLeft") { panel.querySelector("#guidePrevious").click(); event.preventDefault(); }
  });
  panel.querySelector("#guideClose").addEventListener("click", () => close(true, { skipped: true }));
  panel.querySelector("#guideSkip").addEventListener("click", () => close(true, { skipped: true }));
  // 窗口尺寸变化、dock/摇杆高度回写后，描边要跟着重算，否则会停在旧位置
  const redraw = () => { if (!panel.hidden) drawRings(); };
  window.addEventListener("resize", redraw);
  window.addEventListener("orientationchange", () => setTimeout(redraw, 200));
  panel.querySelector("#guidePrevious").addEventListener("click", () => {
    if (current > 0) { current -= 1; render(); }
  });
  panel.querySelector("#guideNext").addEventListener("click", () => {
    if (current === STEPS.length - 1) close();
    else { current += 1; render(); }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) close();
  });

  return {
    startIfFirstVisit: () => open(),
    open: () => open({ force: true }),
    close: () => close(),
  };
}
