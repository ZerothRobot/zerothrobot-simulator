// 进球反馈：横幅 + 彩带。纯展示组件——只写 DOM，不持有仿真状态（和 feedback.js 同类）。


import { tr } from "../i18n.js";

const COLORS = ["#13c7da", "#6ad5e8", "#ff8f2b", "#4ade80", "#f6f6f6"];

export function createCelebrate({ $ }) {
  const banner = $("goalBanner");
  const bannerCount = $("goalBannerCount");
  const layer = $("confetti");
  let bannerTimer = 0;
  let clearTimer = 0;

  function burst(pieces = 34) {
    if (!layer) return;
    layer.replaceChildren();
    for (let index = 0; index < pieces; index += 1) {
      const piece = document.createElement("i");
      // 起点散布在舞台中上部，横向漂移 + 下落 + 自转，全部交给 CSS 动画。
      const x = 50 + (Math.random() - .5) * 64;
      const dx = (Math.random() - .5) * 46;
      const dy = 30 + Math.random() * 34;
      const rot = (Math.random() - .5) * 900;
      piece.style.cssText = [
        `--x:${x.toFixed(1)}%`,
        `--dx:${dx.toFixed(1)}vmin`,
        `--dy:${dy.toFixed(1)}vmin`,
        `--rot:${rot.toFixed(0)}deg`,
        `--delay:${(Math.random() * .18).toFixed(2)}s`,
        `--dur:${(.9 + Math.random() * .7).toFixed(2)}s`,
        `--w:${(4 + Math.random() * 5).toFixed(1)}px`,
        `--h:${(7 + Math.random() * 8).toFixed(1)}px`,
        `--c:${COLORS[index % COLORS.length]}`,
      ].join(";");
      layer.append(piece);
    }
    window.clearTimeout(clearTimer);
    clearTimer = window.setTimeout(() => layer.replaceChildren(), 2100);
  }

  function goal(count) {
    if (banner) {
      if (bannerCount) bannerCount.textContent = tr("第 {0} 球", count);
      banner.hidden = false;
      banner.classList.remove("show");
      void banner.offsetWidth; // 重启动画：同一球门连进两球也要再播一次
      banner.classList.add("show");
      window.clearTimeout(bannerTimer);
      bannerTimer = window.setTimeout(() => {
        banner.hidden = true;
        banner.classList.remove("show");
      }, 1500);
    }
    burst();
  }

  return { goal, burst };
}
