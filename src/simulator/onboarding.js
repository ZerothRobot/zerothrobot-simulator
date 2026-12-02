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
    title: "场景就是操作台",
    description: "空白处拖动旋转、滚轮缩放、按住中键拖动平移。左右拖动不会误触，双击地面才是下指令。",
    touchDescription: "单指拖动旋转、双指开合缩放，双指拖动平移。双击地面会下指令，所以轻点拖动不会误触。",
  },
  {
    target: "selectors",
    box: "#topSelectors",
    side: "bottom-left",
    title: "先选机器人，再选策略",
    description: "左边选机器人，右边选策略。速度指令策略能点击地面行走；动作跟踪策略会出现参考片段，可选行走、舞蹈、跳跃、跌倒起身。",
  },
  {
    target: "viewport",
    box: ".scene-canvas",
    side: "bottom-center",
    title: "双击地面让它自己走",
    description: "双击（触屏长按约半秒）地面任意位置即可下目标，斜坡、台阶、障碍场景都可用；指示环贴在被点到的表面上。按 Escape 可取消目标。",
    touchDescription: "长按地面约半秒即可下目标，斜坡、台阶、障碍场景都可用。摇杆一动就取消自动行走、切回手动。",
  },
  {
    target: "controller",
    box: "#libControl",
    side: "top-left",
    title: "随时接管：摇杆 / 键盘 / 手柄",
    description: "左摇杆前后与横移，右摇杆转向；WASD + QE、Xbox 手柄同样可用。底部「控制」里能调三轴速度限幅，并实时读回机体线速度。",
    touchDescription: "左摇杆前后与横移，右摇杆转向，连接手柄后也可用实体摇杆。任何操作都会取消自动行走并立即接管。",
  },
  {
    target: "tools",
    box: "#dock",
    side: "top-left",
    title: "四个库与工具菜单",
    description: "底部四栏各管一件事：外观换整机配色、场景换地形、控制调限幅、遥测看角速度与姿态角。顶栏「工具」放录制、导出、全屏和重看引导。",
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
  };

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
    activeTargets = [...document.querySelectorAll(step.box || `[data-guide-target="${step.target}"]`)];
    activeTargets.forEach((target) => target.classList.add("guide-target-active"));
    title.textContent = step.title;
    description.textContent = touch && step.touchDescription ? step.touchDescription : step.description;
    stepLabel.textContent = `快速上手 · ${String(current + 1).padStart(2, "0")} / ${String(STEPS.length).padStart(2, "0")}`;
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

  // 关闭后保留右下角的"?"入口：跳过引导不等于再也找不到说明。
  function testScrim(hideScrim) {
    const scrim = document.querySelector("#guideScrim");
    const replay = document.querySelector("#guideReplay");
    if (scrim) scrim.hidden = hideScrim;
    if (replay) replay.hidden = !hideScrim;
  }
  document.addEventListener("keydown", (event) => {
    if (panel.hidden) return;
    if (event.key === "Escape") { close(true, { skipped: true }); return; }
    if (event.key === "ArrowRight" || event.key === "Enter") { panel.querySelector("#guideNext").click(); event.preventDefault(); return; }
    if (event.key === "ArrowLeft") { panel.querySelector("#guidePrevious").click(); event.preventDefault(); }
  });
  document.querySelector("#guideReplay")?.addEventListener("click", () => { open({ force: true }); });
  panel.querySelector("#guideClose").addEventListener("click", () => close(true, { skipped: true }));
  panel.querySelector("#guideSkip").addEventListener("click", () => close(true, { skipped: true }));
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
