// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    管理仿真启动、停止、固定步进调度及页面不可见时的暂停。
 *    物理步和策略推理由调用方提供，避免生命周期模块依赖具体模型实现。
 */

import { createFixedStepLoop } from "./fixed-step-loop.js";

export function createSimulationLifecycle({
  document,
  getContext,
  period,
  step,
  onError,
  onStateChange = () => {},
}) {
  const loop = createFixedStepLoop({
    period,
    step,
    onError: (error) => {
      getContext().simulation.running = false;
      onStateChange(false, "error", error);
      onError(error);
    },
  });

  // 记住"这次暂停是因为页面被切走"，回到页面才自动继续；用户手动暂停不算
  let pausedByVisibility = false;

  async function stop({ resumeLabel = false, reason } = {}) {
    getContext().simulation.running = false;
    pausedByVisibility = reason === "hidden";
    onStateChange(false, reason || (resumeLabel ? "suspended" : "stopped"));
    await loop.stop();
  }

  function start() {
    const context = getContext();
    if (document.hidden || context.selectionBusy || !context.policySession || context.simulation.running) return false;
    pausedByVisibility = false;
    context.simulation.running = true;
    onStateChange(true, "started");
    loop.start();
    return true;
  }

  function rebase() {
    loop.rebase();
  }

  function installVisibilityHandler() {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        // 切走就停，省电；同时记下来，回来时自动继续
        if (getContext().simulation.running) void stop({ resumeLabel: true, reason: "hidden" });
        return;
      }
      // 回到页面：只有"因切走而暂停"的情况才自动继续，手动暂停保持暂停
      if (!pausedByVisibility) return;
      if (start()) onStateChange(true, "resumed");
    });
  }

  return { start, stop, rebase, installVisibilityHandler, phase: () => loop.phase() };
}
