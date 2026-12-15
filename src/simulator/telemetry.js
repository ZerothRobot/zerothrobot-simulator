// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    绘制机体系三轴角速度与三轴姿态角曲线，并更新遥测图例、线速度回读。
 */

import * as THREE from "three";
import { tr } from "./i18n.js";

// 曲线序列：前三项为机体系角速度，后三项为姿态角（度）。
// dark 是深色舞台下的配色：原来的 #0a0a0a（横滚角）画在深色底上会直接消失。
const TWIST_SERIES = [
  { label: "ωx", name: tr("横滚角速度"), unit: "rad/s", color: "#c02626", dark: "#ff7a7a" },
  { label: "ωy", name: tr("俯仰角速度"), unit: "rad/s", color: "#1a7f45", dark: "#4ade80" },
  { label: "ωz", name: tr("偏航角速度"), unit: "rad/s", color: "#1499ac", dark: "#45d3e2" },
  { label: "roll", name: tr("横滚角"), unit: "°", color: "#0a0a0a", dark: "#f0f0fa" },
  { label: "pitch", name: tr("俯仰角"), unit: "°", color: "#3aa8b3", dark: "#c084fc" },
  { label: "yaw", name: tr("偏航角"), unit: "°", color: "#6b6b6b", dark: "#8b949c" },
];
const HISTORY_LENGTH = 90;

const isDarkTheme = () => (document.documentElement.dataset.theme || "dark") !== "light";
const seriesColor = (series) => (isDarkTheme() ? series.dark : series.color);

export function createTelemetry({ $, getContext }) {
  let lastTelemetryDraw = 0;
  const twistHistory = [];
  const rotation = new THREE.Quaternion();
  const linear = new THREE.Vector3();

  // 图例：颜色点 + 轴名 + 实时数值，和曲线一一对应。
  const legend = $("twistLegend");
  const legendDots = [];
  const legendValues = TWIST_SERIES.map((series) => {
    const item = document.createElement("div");
    item.className = "twist-item";
    item.innerHTML = `<i style="background:${seriesColor(series)}" aria-hidden="true"></i><span class="tw">${series.label}</span><output>0.00</output>`;
    item.title = `${series.name} / ${series.unit}`;
    legend.append(item);
    legendDots.push(item.querySelector("i"));
    return item.querySelector("output");
  });
  // 画布底色/网格/标注跟着主题走：读 CSS 变量，主题切换后重算一次（缓存按主题键失效）。
  let palette = null;
  let paletteTheme = null;
  const chartPalette = () => {
    const theme = isDarkTheme() ? "dark" : "light";
    if (paletteTheme === theme) return palette;
    const styles = getComputedStyle(document.documentElement);
    palette = {
      bg: styles.getPropertyValue("--raised").trim() || "#ffffff",
      grid: styles.getPropertyValue("--hair").trim() || "#ececec",
      axis: styles.getPropertyValue("--hair-strong").trim() || "#d0d0d0",
      label: styles.getPropertyValue("--text-faint").trim() || "#9a9a9a",
    };
    paletteTheme = theme;
    TWIST_SERIES.forEach((series, index) => { legendDots[index].style.background = seriesColor(series); });
    return palette;
  };

  // MuJoCo 自由关节：qvel[0..2] 是世界系线速度，qvel[3..5] 已机体系角速度。
  // 线速度旋到机体系，姿态角从四元数解出，统一成"角速度 + 角度"两组。
  function readTwist(data) {
    const [w, x, y, z] = [data.qpos[3], data.qpos[4], data.qpos[5], data.qpos[6]];
    rotation.set(x, y, z, w).invert();
    linear.set(data.qvel[0], data.qvel[1], data.qvel[2]).applyQuaternion(rotation);
    const roll = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
    const pitch = Math.asin(THREE.MathUtils.clamp(2 * (w * y - z * x), -1, 1));
    const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
    const deg = THREE.MathUtils.radToDeg;
    return {
      series: [data.qvel[3], data.qvel[4], data.qvel[5], deg(roll), deg(pitch), deg(yaw)],
      body: [linear.x, linear.y, linear.z],
      angles: [deg(roll), deg(pitch)],
    };
  }

  // 重置仿真时清掉曲线历史：否则图表还挂着摔倒时的尖峰，与实时数值自相矛盾。
  function reset() {
    twistHistory.length = 0;
    lastTelemetryDraw = 0;
  }

  function drawActionChart() {
    const canvas = $("actionChart");
    const context = canvas.getContext("2d");
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssWidth = canvas.clientWidth || 320;
    const cssHeight = canvas.clientHeight || 132;
    const pixelWidth = Math.round(cssWidth * dpr);
    const pixelHeight = Math.round(cssHeight * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const width = cssWidth, height = cssHeight;
    const colors = chartPalette();
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    context.fillStyle = colors.bg;
    context.fillRect(0, 0, width, height);
    context.strokeStyle = colors.grid;
    context.lineWidth = 1;
    for (let row = 1; row < 4; row += 1) { const y = height * row / 4; context.beginPath(); context.moveTo(0, y); context.lineTo(width, y); context.stroke(); }
    context.strokeStyle = colors.axis;
    context.beginPath(); context.moveTo(0, height / 2); context.lineTo(width, height / 2); context.stroke();

    const samples = twistHistory;
    // 角速度(rad/s)与姿态角(°)量纲差一个数量级，必须各自归一化：
    // 否则 ±12° 的俯仰会把 ω 压成贴零直线（此前就出现了这个伪影）。
    let peakOmega = 0.4, peakAngle = 4;
    for (const sample of samples) {
      for (let i = 0; i < 3; i += 1) peakOmega = Math.max(peakOmega, Math.abs(sample[i]));
      for (let i = 3; i < 6; i += 1) peakAngle = Math.max(peakAngle, Math.abs(sample[i]));
    }
    const scaleOmega = height / 2 * 0.9 / peakOmega;
    const scaleAngle = height / 2 * 0.9 / peakAngle;
    if (samples.length > 1) {
      TWIST_SERIES.forEach((series, index) => {
        const scale = index < 3 ? scaleOmega : scaleAngle;
        context.beginPath();
        context.strokeStyle = seriesColor(series);
        context.globalAlpha = index < 3 ? .9 : .6;
        if (index >= 3) context.setLineDash([4, 3]); else context.setLineDash([]);
        samples.forEach((sample, i) => {
          const x = i * width / (samples.length - 1);
          const y = height / 2 - sample[index] * scale;
          if (i) context.lineTo(x, y); else context.moveTo(x, y);
        });
        context.stroke();
      });
      context.setLineDash([]);
    }
    context.globalAlpha = 1;
    context.fillStyle = colors.label;
    context.font = '12px "Fusion Pixel 12px Mono", ui-monospace, Menlo, Consolas, monospace';
    context.textAlign = "right";
    context.textBaseline = "middle";
    context.fillText(`ω ±${peakOmega.toFixed(1)}`, width - 4, 10);
    context.fillText(tr("角 ±{0}°", peakAngle.toFixed(0)), width - 4, height - 10);
    context.textAlign = "left";
  }

  function updateTelemetry() {
    if (performance.now() - lastTelemetryDraw < 100) return;
    const { data } = getContext();
    if (!data) return;
    lastTelemetryDraw = performance.now();
    const twist = readTwist(data);
    twistHistory.push(twist.series);
    if (twistHistory.length > HISTORY_LENGTH) twistHistory.shift();
    const num = (v) => (Math.abs(v) < 0.005 ? 0 : v).toFixed(2);
    if ($("monitorPanel").offsetParent) {
      legendValues.forEach((output, index) => { output.textContent = num(twist.series[index]); });
      $("bodyContacts").textContent = String(data.ncon ?? 0);
      $("bodyPosition").textContent = `x ${num(data.qpos[0])} · y ${num(data.qpos[1])} · z ${num(data.qpos[2])} m`;
      drawActionChart();
    }
    if (!$("bodyVel").offsetParent) return;
    // 控制区回读机体系线速度（与曲线同一份数据）。
    $("bodyVx").textContent = `${num(twist.body[0])} m/s`;
    $("bodyVy").textContent = `${num(twist.body[1])} m/s`;
    // 第三格跟速度指令的第三轴保持一致：yaw 是角速度，单位 rad/s。
    $("bodyWz").textContent = `${num(twist.series[2])} rad/s`;
  }

  return { drawActionChart, updateTelemetry, reset };
}
