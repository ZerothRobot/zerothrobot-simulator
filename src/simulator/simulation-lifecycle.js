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

  async function stop({ resumeLabel = false, reason } = {}) {
    getContext().simulation.running = false;
    onStateChange(false, reason || (resumeLabel ? "suspended" : "stopped"));
    await loop.stop();
  }

  function start() {
    const context = getContext();
    if (document.hidden || context.selectionBusy || !context.policySession || context.simulation.running) return false;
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
      if (!document.hidden || !getContext().simulation.running) return;
      void stop({ resumeLabel: true, reason: "hidden" });
    });
  }

  return { start, stop, rebase, installVisibilityHandler };
}
