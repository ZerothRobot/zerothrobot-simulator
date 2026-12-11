// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    手柄设备选择与摇杆读取的纯函数。
 *    浏览器侧状态（navigator.getGamepads、防抖计时）留在 user-controls，这里只做无副作用判定，
 *    便于单测覆盖"空映射 / index 漂移 / 只有两个轴"这些真实设备差异。
 */


import { tr } from "./i18n.js";

const DEFAULT_ID_HINT = /xbox|xinput|045e|microsoft|wireless controller/i;

/**
 * 从 navigator.getGamepads() 的快照里挑一只可用手柄。
 * 顺序：上次用过的同一只（index|id 相同）> mapping 为 standard > id 像 Xbox/XInput > 有摇杆 > 第一个。
 * 不能只认 standard：部分接收器与第三方 XInput 封装在刚连上或休眠唤醒后会短暂报空映射。
 */
export function pickGamepad(list, lastKey = null, idHint = DEFAULT_ID_HINT) {
  const pads = [];
  for (const pad of list || []) if (pad) pads.push(pad);
  if (!pads.length) return null;
  return pads.find((pad) => `${pad.index}|${pad.id}` === lastKey)
    || pads.find((pad) => pad.mapping === "standard")
    || pads.find((pad) => idHint.test(pad.id || ""))
    || pads.find((pad) => (pad.axes?.length || 0) >= 2)
    || pads[0];
}

/** 读一根摇杆轴：非数值当 0，落在死区内也当 0（避免手柄回中不良导致机器人慢慢漂）。 */
export function readStick(pad, index, deadZone = 0.14) {
  const value = pad?.axes?.[index];
  if (!Number.isFinite(value)) return 0;
  return Math.abs(value) < deadZone ? 0 : value;
}

/** 手柄身份键：index + id，用于重连后优先复用同一只。 */
export function gamepadKey(pad) {
  return pad ? `${pad.index}|${pad.id}` : null;
}

/**
 * 推断摇杆轴的位置与死区。
 * 各平台差异（实测/已知）：
 *  - Windows + Chrome：XInput 走 standard 映射，轴序 LX,LY,RX,RY；
 *  - Linux + Chrome/Firefox：不少手柄是 DirectInput，轴序 LX,LY,LT,RX,RY,RT（扳机也是轴），
 *    此时把轴 2 当右摇杆会导致"一按扳机机器人就转"；
 *  - macOS Safari：多数手柄 mapping 为空、4 个轴，轴序仍是 LX,LY,RX,RY。
 * 规则：standard 映射按 0/1/2；空映射且轴数 ≥ 5 认为有扳机轴，右摇杆取 3；其余取 2。
 */
export function stickLayout(pad, override = null) {
  if (override === "standard") return { leftX: 0, leftY: 1, rightX: 2, deadZone: 0.14, reason: "override:standard" };
  if (override === "directinput") return { leftX: 0, leftY: 1, rightX: 3, deadZone: 0.2, reason: "override:directinput" };
  const axes = pad?.axes || [];
  if (pad?.mapping === "standard") return { leftX: 0, leftY: 1, rightX: 2, deadZone: 0.14, reason: "standard" };
  // 保守判断：只有"轴 2 静止时贴着 -1（扳机松开）且轴 3 在中位"才认为扳机占了轴 2。
  // 之前只要轴数 ≥ 5 就假定 DirectInput，会把 standard 布局的 6 轴手柄（LX,LY,RX,RY,LT,RT）
  // 的转向轴读成轴 3（其实是 RY），表现为"手柄基本没反应"。
  const triggerAtRest = axes.length >= 5 && Math.abs(axes[2] + 1) < 0.3 && Math.abs(axes[3] || 0) < 0.5;
  if (triggerAtRest) return { leftX: 0, leftY: 1, rightX: 3, deadZone: 0.2, reason: "trigger-at-axis2" };
  return { leftX: 0, leftY: 1, rightX: 2, deadZone: 0.14, reason: axes.length ? "default" : "no-axes" };
}

/** 状态栏用的短名：把各平台的 id 归一到「Xbox 手柄 / 手柄」两种说法。 */
export function describeGamepad(pad) {
  if (!pad) return null;
  const id = pad.id || "";
  if (/xbox|xinput|045e|microsoft/i.test(id)) return tr("Xbox 手柄");
  if (/dualshock|dualsense|playstation|054c/i.test(id)) return tr("PlayStation 手柄");
  if (/switch|joy-?con|pro controller|057e/i.test(id)) return tr("Switch 手柄");
  return tr("手柄");
}

/** 一段可读的平台签名，出问题时方便反馈（也用于调试面板）。 */
export function platformSignature(nav = globalThis.navigator) {
  const ua = nav?.userAgent || "";
  const platform = nav?.platform || nav?.userAgentData?.platform || "";
  const os = /windows/i.test(platform + ua) ? "windows"
    : /mac/i.test(platform + ua) ? "macos"
      : /linux|x11/i.test(platform + ua) ? "linux"
        : "unknown";
  const browser = /edg\//i.test(ua) ? "edge"
    : /chrome|crios/i.test(ua) ? "chrome"
      : /firefox/i.test(ua) ? "firefox"
        : /safari/i.test(ua) ? "safari"
          : "unknown";
  return { os, browser };
}
