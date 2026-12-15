// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    验证设备能力检测、档位解析、lastInput 动态判定与帧率调节器。
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  QUALITY_PROFILES,
  createFpsGovernor,
  detectCapabilities,
  downgradeTier,
  isTouchDevice,
  resolveTier,
  renderPixelRatio,
} from "../src/simulator/quality.js";

const media = (queries) => (query) => ({ matches: Boolean(queries[query]) });

const desktop = () => detectCapabilities({
  matchMedia: media({ "(pointer: fine)": true, "(hover: hover)": true }),
  navigator: { maxTouchPoints: 0, deviceMemory: 16 },
  window: { innerWidth: 1920, innerHeight: 1080 },
});

const phone = () => detectCapabilities({
  matchMedia: media({ "(pointer: coarse)": true }),
  navigator: { maxTouchPoints: 5, deviceMemory: 4 },
  window: { innerWidth: 390, innerHeight: 844 },
});

test("桌面默认完整档", () => {
  assert.equal(resolveTier(desktop()), "full");
});

test("触屏小屏判为均衡档", () => {
  assert.equal(resolveTier(phone()), "balanced");
});

test("软件渲染直接轻量档", () => {
  const caps = detectCapabilities({
    matchMedia: media({ "(pointer: fine)": true, "(hover: hover)": true }),
    navigator: { maxTouchPoints: 0 },
    window: { innerWidth: 1920, innerHeight: 1080 },
    glRenderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)",
  });
  assert.equal(caps.softwareGL, true);
  assert.equal(resolveTier(caps), "light");
});

test("低内存桌面降为均衡档", () => {
  const caps = detectCapabilities({
    matchMedia: media({ "(pointer: fine)": true, "(hover: hover)": true }),
    navigator: { maxTouchPoints: 0, deviceMemory: 2 },
    window: { innerWidth: 1920, innerHeight: 1080 },
  });
  assert.equal(resolveTier(caps), "balanced");
});

test("手动偏好优先于自动判定", () => {
  assert.equal(resolveTier(phone(), "full"), "full");
  assert.equal(resolveTier(desktop(), "light"), "light");
  assert.equal(resolveTier(desktop(), "不存在的档位"), "full");
});

test("触屏笔记本插鼠标用键盘后判回桌面（lastInput 动态切换）", () => {
  const hybrid = detectCapabilities({
    matchMedia: media({ "(pointer: coarse)": true, "(pointer: fine)": true, "(hover: hover)": true }),
    navigator: { maxTouchPoints: 10 },
    window: { innerWidth: 1400, innerHeight: 900 },
  });
  assert.equal(isTouchDevice(hybrid, "touch"), true);
  assert.equal(isTouchDevice(hybrid, "keyboard"), false);
  assert.equal(isTouchDevice(hybrid, "mouse"), false);
  assert.equal(resolveTier(hybrid, "auto", "keyboard"), "full");
});

test("无触摸能力的设备永不判为触屏", () => {
  assert.equal(isTouchDevice(desktop(), "touch"), false);
});

test("降档链 full→balanced→light 且 light 不再降", () => {
  assert.equal(downgradeTier("full"), "balanced");
  assert.equal(downgradeTier("balanced"), "light");
  assert.equal(downgradeTier("light"), "light");
});

test("画质档案 DPR 递减、轻量档关阴影", () => {
  assert.ok(QUALITY_PROFILES.full.dpr > QUALITY_PROFILES.balanced.dpr);
  assert.ok(QUALITY_PROFILES.balanced.dpr > QUALITY_PROFILES.light.dpr);
  assert.equal(QUALITY_PROFILES.light.shadows, false);
});

test("帧率调节器持续低帧降一档，恢复后不升档", () => {
  const downgrades = [];
  const governor = createFpsGovernor({ thresholdFps: 24, sustainMs: 5000, onDowngrade: (tier, fps) => downgrades.push({ tier, fps }) });
  let tier = "full";
  let timestamp = 0;
  // 前 6 秒约 15fps（66ms 帧间隔）
  for (let i = 0; i < 90; i += 1) {
    timestamp += 66;
    tier = governor.frame(timestamp, tier);
  }
  assert.equal(tier, "balanced");
  assert.equal(downgrades.length, 1);
  // 恢复到 60fps，档位保持 balanced（只降不升）
  for (let i = 0; i < 120; i += 1) {
    timestamp += 16.7;
    tier = governor.frame(timestamp, tier);
  }
  assert.equal(tier, "balanced");
});

test("帧率调节器忽略切后台造成的大间隔", () => {
  const governor = createFpsGovernor({ thresholdFps: 24, sustainMs: 5000 });
  let tier = "full";
  governor.frame(0, tier);
  tier = governor.frame(60000, tier);
  for (let i = 0; i < 30; i += 1) tier = governor.frame(60000 + (i + 1) * 16.7, tier);
  assert.equal(tier, "full");
});

test("reset 清空统计，隐藏恢复后不误降档", () => {
  const governor = createFpsGovernor({ thresholdFps: 24, sustainMs: 5000 });
  let tier = "full";
  for (let i = 0; i < 60; i += 1) tier = governor.frame(i * 66, tier);
  governor.reset();
  for (let i = 0; i < 30; i += 1) tier = governor.frame(10000 + i * 16.7, tier);
  assert.equal(tier, "full");
});
test("绘图缓冲区同时受设备像素比、档位和总像素数限制", () => {
  for (const profile of Object.values(QUALITY_PROFILES)) {
    for (const [width, height, dpr] of [[320, 568, 3], [1366, 768, 1], [3840, 2160, 2], [5120, 2880, 3]]) {
      const ratio = renderPixelRatio(profile, width, height, dpr);
      assert.ok(ratio > 0 && ratio <= Math.min(dpr, profile.dpr));
      assert.ok(Math.floor(width * ratio) * Math.floor(height * ratio) <= profile.pixels);
    }
  }
  assert.equal(renderPixelRatio(QUALITY_PROFILES.full, 3840, 2160, 2), 1);
  assert.equal(renderPixelRatio(QUALITY_PROFILES.balanced, 390, 844, 3), 1.5);
});

test("均衡档使用较小的阴影贴图并限制更新频率", () => {
  const { full, balanced, light } = QUALITY_PROFILES;
  assert.equal(full.shadowSize, 2048);
  assert.equal(balanced.shadowSize, 1024);
  assert.equal(balanced.shadowHz, 30);
  assert.equal(light.shadowSize, 0);
});
