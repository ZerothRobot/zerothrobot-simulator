// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    手柄选择与摇杆读取的回归测试。
 *    覆盖真实设备上出现过的差异：空映射、index 漂移、只有两个轴、死区。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { describeGamepad, gamepadKey, pickGamepad, platformSignature, readStick, stickLayout } from "../src/simulator/gamepad.js";

const pad = (overrides) => ({
  index: 0, id: "Xbox Wireless Controller", mapping: "standard",
  axes: [0, 0, 0, 0], buttons: [], connected: true, ...overrides,
});

test("空列表返回 null", () => {
  assert.equal(pickGamepad([]), null);
  assert.equal(pickGamepad([null, null]), null);
  assert.equal(pickGamepad(null), null);
});

test("映射为空但 id 像 Xbox 的手柄也要认（接收器唤醒后常见）", () => {
  const empty = pad({ mapping: "", id: "Xbox Wireless Controller (Vendor: 045e)" });
  assert.equal(pickGamepad([empty]), empty);
});

test("没有映射、id 也不像 Xbox，但有摇杆的手柄同样可用", () => {
  const generic = pad({ mapping: "", id: "Generic USB Joystick" });
  assert.equal(pickGamepad([generic]), generic);
});

test("优先复用上次那只手柄，index 漂移也能找到", () => {
  const first = pad({ index: 0, id: "Xbox Wireless Controller" });
  const second = pad({ index: 3, id: "Xbox Wireless Controller" });
  assert.equal(pickGamepad([first, second], gamepadKey(second)), second);
});

test("没有历史记录时优先 standard 映射", () => {
  const legacy = pad({ index: 1, id: "Unknown pad", mapping: "" });
  const standard = pad({ index: 2, id: "Xbox Wireless Controller", mapping: "standard" });
  assert.equal(pickGamepad([legacy, standard]), standard);
});

test("只有两个轴的手柄也能选中（右摇杆读 0 而不是报错）", () => {
  const twoAxes = pad({ axes: [0.7, 0.2] });
  const picked = pickGamepad([twoAxes]);
  assert.equal(picked, twoAxes);
  assert.equal(readStick(picked, 2), 0);
});

test("摇杆死区与非数值", () => {
  const device = pad({ axes: [0.05, -0.5, Number.NaN, 1] });
  assert.equal(readStick(device, 0), 0);      // 死区内
  assert.equal(readStick(device, 1), -0.5);   // 超出死区原样返回
  assert.equal(readStick(device, 2), 0);      // NaN
  assert.equal(readStick(device, 3), 1);
  assert.equal(readStick(device, 9), 0);      // 索引不存在
  assert.equal(readStick(device, 0, 0.01), 0.05); // 死区可覆盖
});

test("standard 映射用 0/1/2 三个轴", () => {
  const layout = stickLayout(pad({ mapping: "standard" }));
  assert.equal(layout.leftX, 0);
  assert.equal(layout.leftY, 1);
  assert.equal(layout.rightX, 2);
  assert.equal(layout.deadZone, 0.14);
  assert.equal(layout.reason, "standard");
});

test("DirectInput（Linux/Firefox 常见）：扳机停在 -1，右摇杆在轴 3", () => {
  const directInput = pad({ mapping: "", axes: [0, 0, -1, 0, 0, -1] });
  const layout = stickLayout(directInput);
  assert.equal(layout.rightX, 3, "右摇杆应取轴 3，否则扳机会被当成转身");
  assert.equal(layout.deadZone, 0.2, "这类设备回中偏差大，死区放宽");
  assert.equal(layout.reason, "trigger-at-axis2");
});

test("standard 布局但有 6 个轴（LX,LY,RX,RY,LT,RT）：右摇杆仍在轴 2", () => {
  const sixAxis = pad({ mapping: "", axes: [0, 0, 0, 0, -1, -1] });
  const layout = stickLayout(sixAxis);
  assert.equal(layout.rightX, 2, "轴 2 停在中位，说明它是右摇杆而不是扳机");
  assert.equal(layout.reason, "default");
});

test("手动覆盖优先于自动推断", () => {
  const sixAxis = pad({ mapping: "", axes: [0, 0, 0, 0, -1, -1] });
  assert.equal(stickLayout(sixAxis, "directinput").rightX, 3);
  assert.equal(stickLayout(pad({ mapping: "standard" }), "standard").rightX, 2);
});

test("macOS Safari：空映射但只有 4 个轴，仍按 0/1/2", () => {
  const safariPad = pad({ mapping: "", axes: [0, 0, 0, 0] });
  assert.equal(stickLayout(safariPad).rightX, 2);
});

test("按 id 归一设备名", () => {
  assert.equal(describeGamepad(pad({ id: "Xbox Wireless Controller (Vendor: 045e)" })), "Xbox 手柄");
  assert.equal(describeGamepad(pad({ id: "Microsoft X-Box 360 pad" })), "Xbox 手柄");
  assert.equal(describeGamepad(pad({ id: "DualSense Wireless Controller (Vendor: 054c)" })), "PlayStation 手柄");
  assert.equal(describeGamepad(pad({ id: "Pro Controller (Vendor: 057e)" })), "Switch 手柄");
  assert.equal(describeGamepad(pad({ id: "Generic USB Joystick" })), "手柄");
  assert.equal(describeGamepad(null), null);
});

test("平台签名能从 UA 识别系统与浏览器", () => {
  const ua = (userAgent, platform = "") => platformSignature({ userAgent, platform });
  assert.deepEqual(ua("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120", "Win32"), { os: "windows", browser: "chrome" });
  assert.deepEqual(ua("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.0 Safari/605", "MacIntel"), { os: "macos", browser: "safari" });
  assert.deepEqual(ua("Mozilla/5.0 (X11; Ubuntu; Linux x86_64) Firefox/121", "Linux x86_64"), { os: "linux", browser: "firefox" });
  assert.deepEqual(ua("Mozilla/5.0 (X11; Linux x86_64) Chrome/120 Edg/120", "Linux x86_64"), { os: "linux", browser: "edge" });
});
