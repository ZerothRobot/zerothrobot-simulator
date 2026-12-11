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
  let scheduledPeriod = period();

  function rebase() {
    origin = now();
    completed = 0;
    clockVersion += 1;
  }

  // 周期变了必须重对时钟：截止时间是 origin + (completed+1) * period()，
  // 不重对的话切到慢放（周期翻倍）会把下一个截止时间推到"已跑步数 × 新旧周期差"之后，
  // 表现为点完慢放先冻结几秒（实测跑 6 s 后切 0.5× 冻结 ~6 s）。
  function syncPeriod() {
    const nextPeriod = period();
    if (nextPeriod !== scheduledPeriod) {
      scheduledPeriod = nextPeriod;
      rebase();
    }
    return scheduledPeriod;
  }

  function queue(current) {
    if (!active || current !== generation) return;
    const currentPeriod = syncPeriod();
    const delay = Math.max(0, origin + (completed + 1) * currentPeriod - now());
    timer = schedule(() => {
      timer = null;
      inFlight = advance(current);
    }, delay);
  }

  async function advance(current) {
    const isCurrent = () => active && current === generation;
    if (!isCurrent()) return;
    const currentPeriod = syncPeriod();
    // 定时器可能提前唤醒，只有达到单调时钟的截止时间才执行。
    if (now() < origin + (completed + 1) * currentPeriod) {
      queue(current);
      return;
    }
    const version = clockVersion;
    // 粗粒度唤醒（后台定时器节流到 1s）仍按契约追补步数；
    // 只有分钟级停摆（断点/长时间冻结）才丢弃积压重对时钟，避免恢复时追补成千上万步。
    if (now() - (origin + completed * currentPeriod) > 2000) rebase();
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
    // 渲染插值用：当前时刻落在"上一步"与"下一步"之间的哪个位置（0..1）。
    // 物理按固定周期走，画面刷新率是另一回事；不插值的话画面只能一格一格跟着物理拍跳。
    // 没在跑、或这一步还没跑完时返回 1（直接用最新状态）。
    phase() {
      if (!active) return 1;
      const currentPeriod = syncPeriod();
      // syncPeriod 可能在周期变化时重对时钟（completed 归零），那一刻没有"上一步"可插值。
      if (completed === 0) return 1;
      return Math.min(1, Math.max(0, (now() - (origin + completed * currentPeriod)) / currentPeriod));
    },
  };
}
