// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    绘制进入仿真场景时的字符流生成过渡。
 */

const GLYPHS = "01アカサタナハマヤラワ+=<>[]{}";
// 过场在首屏关键路径上（过场结束才揭幕），1.8 s 里有 0.9 s 是纯等待：压到 0.9 s，
// 字符流的观感保留，但不再把"能看见机器人"的时间往后推一倍。
const DURATION = 900;

function smoothstep(value) {
  const clamped = Math.max(0, Math.min(1, value));
  return clamped * clamped * (3 - 2 * clamped);
}

function randomGlyph() {
  return GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
}

export function playSceneGeneration(canvas) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return Promise.resolve();
  const context = canvas.getContext("2d");
  if (!context) return Promise.resolve();

  // 取字面量令牌（--chrome / --text / --accent），不要取 --paper / --ink 这类转发变量：
  // 自定义属性的 getPropertyValue 不会解析 var()，拿到 "var(--chrome)" 会被 canvas 当成非法颜色而忽略。
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#0f6b72";
  const ink = getComputedStyle(document.documentElement).getPropertyValue("--text").trim() || "#050505";
  const paper = getComputedStyle(document.documentElement).getPropertyValue("--chrome").trim() || "#fdfdfb";
  let width = 0, height = 0, ratio = 1, columns = [];
  const resize = () => {
    ratio = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    columns = Array.from({ length: Math.ceil(width / 24) }, () => ({
      start: Math.random() * height,
      speed: 36 + Math.random() * 92,
      length: 5 + Math.floor(Math.random() * 11),
    }));
  };
  resize();
  window.addEventListener("resize", resize);
  const started = performance.now();

  return new Promise((resolve) => {
    const draw = (now) => {
      const elapsed = now - started;
      const progress = Math.min(1, elapsed / DURATION);
      const reveal = smoothstep((progress - .12) / .88);
      const time = elapsed / 1000;
      context.clearRect(0, 0, width, height);
      context.globalAlpha = 1 - reveal;
      context.fillStyle = paper;
      context.fillRect(0, 0, width, height);

      const fade = (1 - progress) * .78;
      context.font = '12px "Fusion Pixel 12px Mono", ui-monospace, monospace';
      context.textAlign = "center";
      columns.forEach((column, index) => {
        const x = index * 24 + 12;
        const y = (column.start + time * column.speed) % (height + column.length * 17) - column.length * 17;
        for (let row = 0; row < column.length; row += 1) {
          const glyphY = y - row * 17;
          if (glyphY < -17 || glyphY > height + 17) continue;
          context.globalAlpha = fade * (1 - row / column.length) * (row === 0 ? 1 : .68);
          context.fillStyle = row === 0 ? ink : accent;
          context.fillText(randomGlyph(), x, glyphY);
        }
      });

      const sweepY = progress * height;
      context.globalAlpha = (1 - progress) * .5;
      context.fillStyle = accent;
      context.fillRect(0, sweepY, width, 1);
      context.globalAlpha = 1;
      if (progress < 1) requestAnimationFrame(draw);
      else {
        window.removeEventListener("resize", resize);
        resolve();
      }
    };
    requestAnimationFrame(draw);
  });
}
