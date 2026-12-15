// 倒地 / 起身状态机：只吃「机身竖直度 + 仿真时间」，不碰物理也不碰 DOM，所以能在 Node 里直接测。
//
// 竖直度 = 机身 z 轴 · 世界 up：1 = 站直，0 = 躺平，负数 = 翻过去了。
// 判定分三档：低于 down 算倒地，高于 up 算站直，连续站直 standSeconds 才算「自己站起来了」
// ——策略起身时会先撑起来晃一下再站稳，只看单帧会把「晃到一半」误报成起身成功。

export const FALL_DOWN = .5; // ≈60°：低于它算倒地
export const FALL_UP = .88; // ≈28°：高于它算站直
export const FALL_STAND_SECONDS = .6; // 连续站直这么久才算真起来

/**
 * @param {object} [options]
 * @param {number} [options.down] 倒地阈值
 * @param {number} [options.up] 站直阈值
 * @param {number} [options.standSeconds] 连续站直多久算起身成功
 */
export function createFallTracker({ down = FALL_DOWN, up = FALL_UP, standSeconds = FALL_STAND_SECONDS } = {}) {
  let phase = "up"; // up | down | rising
  let fellAt = 0;
  let upSince = 0;
  const stats = { falls: 0, standUps: 0, lastSeconds: null, bestSeconds: null };

  return {
    get phase() { return phase; },
    get fellAt() { return fellAt; },
    get stats() { return { ...stats }; },
    /** 换机器人 / 复位时调用：状态归零，计数保留（那是这一场的成绩）。 */
    reset() { phase = "up"; fellAt = 0; upSince = 0; },
    clear() { phase = "up"; fellAt = 0; upSince = 0; stats.falls = 0; stats.standUps = 0; stats.lastSeconds = null; stats.bestSeconds = null; },
    /**
     * 每个策略拍喂一次。状态变化时返回事件，否则返回 null。
     * @param {number} tilt 机身竖直度
     * @param {number} now 仿真时间（秒）
     * @returns {{type:"fell", at:number, tilt:number}|{type:"stood", at:number, seconds:number, tilt:number}|null}
     */
    update(tilt, now) {
      if (!Number.isFinite(tilt) || !Number.isFinite(now)) return null;
      if (phase === "up") {
        if (tilt >= down) return null;
        phase = "down";
        fellAt = now;
        upSince = 0;
        stats.falls += 1;
        return { type: "fell", at: now, tilt };
      }
      if (tilt > up) {
        if (phase === "down") { phase = "rising"; upSince = now; return null; }
        if (now - upSince < standSeconds) return null;
        const seconds = Math.max(0, now - fellAt);
        stats.standUps += 1;
        stats.lastSeconds = seconds;
        stats.bestSeconds = stats.bestSeconds === null ? seconds : Math.min(stats.bestSeconds, seconds);
        phase = "up";
        return { type: "stood", at: now, seconds, tilt };
      }
      // 还没站直就又跌回去了：回到 down，起身计时重新来。
      if (phase === "rising") phase = "down";
      return null;
    },
  };
}
