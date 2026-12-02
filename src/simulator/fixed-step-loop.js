// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    使用单调时钟和整数步编号串行调度固定周期任务。
 *    定时器只负责唤醒，任务执行与画面刷新无关。
 */

export function createFixedStepLoop({ step, period, onError, now = () => performance.now(), schedule = setTimeout, cancel = clearTimeout }) {
  let active = false, generation = 0, clockVersion = 0;
  let origin = 0, completed = 0, timer = null;
  let inFlight = Promise.resolve();

  function rebase() {
    origin = now();
    completed = 0;
    clockVersion += 1;
  }

  function queue(current) {
    if (!active || current !== generation) return;
    const delay = Math.max(0, origin + (completed + 1) * period() - now());
    timer = schedule(() => {
      timer = null;
      inFlight = advance(current);
    }, delay);
  }

  async function advance(current) {
    const isCurrent = () => active && current === generation;
    if (!isCurrent()) return;
    // 定时器可能提前唤醒，只有达到单调时钟的截止时间才执行。
    if (now() < origin + (completed + 1) * period()) {
      queue(current);
      return;
    }
    const version = clockVersion;
    // 粗粒度唤醒（后台定时器节流到 1s）仍按契约追补步数；
    // 只有分钟级停摆（断点/长时间冻结）才丢弃积压重对时钟，避免恢复时追补成千上万步。
    if (now() - (origin + completed * period()) > 2000) rebase();
    try {
      await step(isCurrent);
      if (isCurrent() && version === clockVersion) completed += 1;
    } catch (error) {
      if (isCurrent()) {
        active = false;
        generation += 1;
        onError(error);
      }
    } finally {
      queue(current);
    }
  }

  return {
    start() {
      if (active) return;
      active = true;
      const current = ++generation;
      rebase();
      // 快速恢复时先等待旧推理完成，禁止新旧运行并发。
      void inFlight.then(() => queue(current));
    },
    stop() {
      active = false;
      generation += 1;
      if (timer !== null) cancel(timer);
      timer = null;
      return inFlight;
    },
    rebase,
  };
}
