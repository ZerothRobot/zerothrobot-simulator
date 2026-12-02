// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    绘制策略动作曲线并更新仿真状态遥测。
 */

import * as THREE from "three";

export function createTelemetry({ $, getContext }) {
  let lastTelemetryDraw = 0;
function drawActionChart() {
  const { simulation } = getContext();
  const canvas = $("actionChart");
  const context = canvas.getContext("2d");
  const { width, height } = canvas;
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#eef1ea";
  context.fillRect(0, 0, width, height);
  context.strokeStyle = "#d5d9d2";
  context.lineWidth = 1;
  for (let row = 1; row < 4; row += 1) { const y = height * row / 4; context.beginPath(); context.moveTo(0, y); context.lineTo(width, y); context.stroke(); }
  context.strokeStyle = "#1b888f";
  context.beginPath(); context.moveTo(0, height / 2); context.lineTo(width, height / 2); context.stroke();
  const samples = simulation.actionHistory;
  const palette = ["#050505", "#1b888f", "#16733a", "#6ad5e1", "#9b1c1c", "#646861"];
  if (samples.length > 1) {
    for (let joint = 0; joint < simulation.action.length; joint += 1) {
      context.beginPath();
      context.strokeStyle = palette[joint % palette.length];
      context.globalAlpha = joint < 6 ? .78 : .43;
      samples.forEach((sample, index) => {
        const x = index * width / (samples.length - 1);
        const y = height / 2 - THREE.MathUtils.clamp(sample[joint], -1.2, 1.2) * height / 3;
        if (index) context.lineTo(x, y); else context.moveTo(x, y);
      });
      context.stroke();
    }
  }
  context.globalAlpha = 1;
  $("actionValues").replaceChildren(...Array.from(simulation.action, (value, index) => {
    const item = document.createElement("span");
    item.innerHTML = `a${index + 1} <b>${value.toFixed(2)}</b>`;
    return item;
  }));
}

function updateTelemetry() {
  const { data, terrainSlotSet } = getContext();
  if (!data) return;
  $("bodyPosition").textContent = `x ${data.qpos[0].toFixed(2)} · y ${data.qpos[1].toFixed(2)} · z ${data.qpos[2].toFixed(2)}`;
  $("contactCount").textContent = String(data.ncon ?? 0);
  let terrainContacts = 0;
  for (let index = 0; index < data.ncon; index += 1) {
    const contact = data.contact.get(index);
    if (contact && (terrainSlotSet.has(contact.geom1) || terrainSlotSet.has(contact.geom2))) terrainContacts += 1;
  }
  $("terrainContactCount").textContent = String(terrainContacts);
  if (performance.now() - lastTelemetryDraw > 100) {
    drawActionChart();
    lastTelemetryDraw = performance.now();
  }
}

  return { drawActionChart, updateTelemetry };
}
