// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    设备能力检测、画质档位解析与帧率调节器。
 *    纯函数设计，环境经参数注入，可在 Node 中测试。
 *    档位只降不升；手动偏好优先于自动判定。
 */

export const QUALITY_PROFILES = {
  // shadowHz 为零时不限制阴影刷新频率。均衡档保留环境贴图，关闭轮廓光。
  full: { pixels: 3840 * 2160, shadowSize: 2048, shadowHz: 0, dpr: 2, shadows: true, aa: true, pbr: true },
  balanced: { pixels: 2560 * 1440, shadowSize: 1024, shadowHz: 30, dpr: 1.5, shadows: true, aa: true, pbr: true },
  light: { pixels: 1920 * 1080, shadowSize: 0, shadowHz: 0, dpr: 1, shadows: false, aa: false, pbr: false },
};

// 只调整绘图缓冲区，CSS 尺寸和相机投影比例保持一致。
export function renderPixelRatio(profile, width, height, dpr) {
  return Math.min(profile.dpr, dpr, Math.sqrt(profile.pixels / Math.max(1, width * height)));
}

export const QUALITY_PREFERENCE_KEY = "origo-simulator-quality";

export function readGlRenderer(gl) {
  try {
    const extension = gl.getExtension("WEBGL_debug_renderer_info");
    return extension ? String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)) : "";
  } catch {
    return "";
  }
}

export function detectCapabilities(env = {}) {
  const matchMedia = env.matchMedia ?? (() => ({ matches: false }));
  const navigator = env.navigator ?? {};
  const win = env.window ?? {};
  return {
    coarsePointer: matchMedia("(pointer: coarse)").matches,
    finePointer: matchMedia("(pointer: fine)").matches,
    canHover: matchMedia("(hover: hover)").matches,
    maxTouchPoints: navigator.maxTouchPoints || 0,
    deviceMemory: Number.isFinite(navigator.deviceMemory) ? navigator.deviceMemory : null,
    shortSide: Math.min(win.innerWidth || 0, win.innerHeight || 0),
    softwareGL: /swiftshader|llvmpipe|software|basic render/i.test(env.glRenderer ?? ""),
  };
}

// 混合形态设备（触屏笔记本、外接鼠标的平板）按最后一次输入动态判定，
// 媒体查询只作兜底；借鉴 BE UNLIMITED 的 lastInput 方案。
export function isTouchDevice(caps, lastInput = null) {
  if (caps.maxTouchPoints === 0 || lastInput === "keyboard") return false;
  if (lastInput === "touch" || lastInput === "pen") return true;
  if (lastInput === "mouse" && caps.finePointer && caps.canHover) return false;
  return caps.coarsePointer && (!caps.canHover || caps.shortSide <= 1024);
}

export function resolveTier(caps, preference = "auto", lastInput = null) {
  if (preference !== "auto" && QUALITY_PROFILES[preference]) return preference;
  if (caps.softwareGL) return "light";
  const touchSmall = isTouchDevice(caps, lastInput) && caps.shortSide <= 1024;
  const lowMemory = caps.deviceMemory !== null && caps.deviceMemory <= 4;
  return touchSmall || lowMemory ? "balanced" : "full";
}

export function downgradeTier(tier) {
  return tier === "full" ? "balanced" : "light";
}

// 帧率调节器：渲染帧间隔 EMA，持续低于阈值达 sustainMs 降一档。
// 只降不升防震荡；大于 1s 的间隔（切后台/断点）不计入统计。
export function createFpsGovernor({ thresholdFps = 24, sustainMs = 5000, onDowngrade } = {}) {
  let lastTimestamp = null, emaDelta = null, belowSince = null;
  return {
    frame(timestamp, tier) {
      if (lastTimestamp !== null) {
        const delta = timestamp - lastTimestamp;
        if (delta > 0 && delta < 1000) {
          emaDelta = emaDelta === null ? delta : emaDelta * .9 + delta * .1;
          const fps = 1000 / emaDelta;
          if (fps < thresholdFps) {
            belowSince ??= timestamp;
            if (timestamp - belowSince >= sustainMs && tier !== "light") {
              const next = downgradeTier(tier);
              belowSince = null;
              emaDelta = null;
              lastTimestamp = timestamp;
              onDowngrade?.(next, fps);
              return next;
            }
          } else belowSince = null;
        }
      }
      lastTimestamp = timestamp;
      return tier;
    },
    reset() {
      lastTimestamp = null;
      emaDelta = null;
      belowSince = null;
    },
  };
}