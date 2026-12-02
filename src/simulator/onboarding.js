// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    提供首次访问引导、步骤导航、跳过和再次查看功能。
 */

const STORAGE_KEY = "zeroth-simulator-onboarding-v2";
const STEPS = [
  {
    target: "viewport",
    title: "观察仿真场景",
    description: "拖动场景旋转视角，滚动缩放，按住右键拖动平移。机器人状态会在这里实时呈现。",
  },
  {
    target: "selectors",
    title: "选择机器人与策略",
    description: "在顶栏选择机器人模型和控制策略。使用动作跟踪策略时，可在这里选择参考动作片段。",
  },
  {
    target: "viewport",
    title: "双击地面自动行走",
    description: "选择 Origo AMP 平地行走策略并使用平地场景后，双击无障碍地面即可设定目标。机器人会自动启动并走到标记附近；按 Escape 可取消目标。",
  },
  {
    target: "controller",
    title: "手动控制与接管",
    description: "左摇杆控制前后与横移，右摇杆控制转向；也可使用 WASD/QE 键或已连接的 Xbox 手柄。操作任一控制器会取消自动行走并立即接管。",
  },
  {
    target: "tools",
    title: "打开仿真工具",
    description: "工具菜单包含场景重置、动作录制与导出、运动指令、策略监测、地形编辑和全屏显示。",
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

  const render = () => {
    const step = STEPS[current];
    clearTarget();
    activeTargets = [...document.querySelectorAll(`[data-guide-target="${step.target}"]`)];
    activeTargets.forEach((target) => target.classList.add("guide-target-active"));
    title.textContent = step.title;
    description.textContent = step.description;
    stepLabel.textContent = `快速上手 · ${String(current + 1).padStart(2, "0")} / ${String(STEPS.length).padStart(2, "0")}`;
    dots.forEach((dot, index) => dot.classList.toggle("active", index <= current));
    panel.querySelector("#guidePrevious").hidden = current === 0;
    panel.querySelector("#guideNext").innerHTML = current === STEPS.length - 1 ? "完成 <span aria-hidden=\"true\">✓</span>" : "下一步 <span aria-hidden=\"true\">→</span>";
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
