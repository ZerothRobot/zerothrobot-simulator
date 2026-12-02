// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    触屏长按导航状态机：按住超过阈值时长触发，位移超阈值或提前松手取消。
 *    定时器经参数注入，可在 Node 中测试；触发点取原始按压坐标。
 */

export function createLongPress({
  delayMs = 500,
  moveThreshold = 10,
  onStart,
  onTrigger,
  onCancel,
  schedule = (fn, ms) => setTimeout(fn, ms),
  unschedule = (handle) => clearTimeout(handle),
} = {}) {
  let press = null;

  function cancel() {
    if (!press) return;
    unschedule(press.handle);
    const { x, y } = press;
    press = null;
    onCancel?.(x, y);
  }

  return {
    get active() { return press !== null; },
    get pointerId() { return press?.pointerId ?? null; },
    start(pointerId, x, y) {
      cancel();
      const handle = schedule(() => {
        const point = press;
        press = null;
        if (point) onTrigger?.(point.x, point.y);
      }, delayMs);
      press = { pointerId, x, y, handle };
      onStart?.(x, y);
    },
    move(pointerId, x, y) {
      if (!press || press.pointerId !== pointerId) return;
      if (Math.hypot(x - press.x, y - press.y) > moveThreshold) cancel();
    },
    release(pointerId) {
      if (press && press.pointerId === pointerId) cancel();
    },
    cancel,
  };
}