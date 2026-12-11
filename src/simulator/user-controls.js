// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    管理键盘、手柄、虚拟摇杆、速度命令和地面目标导航。
 *    仿真状态与 Three.js 场景通过上下文读取器和回调访问。
 */

import { describeGamepad, gamepadKey, pickGamepad, platformSignature, readStick, stickLayout } from "./gamepad.js";
import { walkingCommand } from "./walk-target.js";
import { supportsPointNavigation } from "./policy-selection.js";
import { tr } from "./i18n.js";

export function createUserControls({ $, THREE, terrainState, TERRAIN_AREA, getContext, setNotice, startSimulation, updatePointer, raycaster, view, robot, walkTargetMarker, terrainVisual, onGamepadActivity = null }) {
  const controllerState = { commandSpeed: [1, 1, 1], keyboardKeys: new Set(), joystick: { left: { x: 0, y: 0 }, right: { x: 0, y: 0 } } };
  let gamepadConnected = false, walkTarget = null;
  // 手柄识别状态（Chrome 只有在页面加载后"按过手柄键"才会暴露 gamepad；
  // Xbox 接收器休眠/重连时条目会短暂变 null，所以掉线要防抖，不能一帧没读到就当作断开）
  const GAMEPAD_LOST_GRACE_MS = 1200;
  const GAMEPAD_ID_HINT = /xbox|xinput|045e|microsoft|wireless controller/i;
  let lastGamepadKey = null;
  let gamepadMissingSince = 0;
  let lastGamepadSnapshot = null;
  let gamepadLabel = null;
  // 页面隐藏时渲染循环会停（rAF 不再回调），而手柄轮询原来挂在渲染循环上，
  // 于是后台几分钟不调 getGamepads()，浏览器可能把设备从列表里摘掉——回来就得插拔接收器。
  // 这里在隐藏期间用独立定时器维持轮询，可见时仍由渲染循环驱动（避免重复）。
  const HIDDEN_POLL_MS = 500;
  let hiddenPoller = null;
  // 轴位只在设备首次出现时判定一次（静止态最可靠），之后沿用，避免用户正推摇杆时改判
  let gamepadActing = false;
  let resolvedLayout = null;
  let resolvedLayoutKey = null;
  // 手动覆盖：URL ?gamepad=standard|directinput，或控制台 window.simulatorGamepadLayout = "standard"
  function layoutOverride() {
    try {
      const fromWindow = globalThis.simulatorGamepadLayout;
      if (fromWindow === "standard" || fromWindow === "directinput") return fromWindow;
    } catch { /* 忽略 */ }
    if (typeof location === "undefined") return null;
    const value = new URLSearchParams(location.search).get("gamepad");
    return value === "standard" || value === "directinput" ? value : null;
  }
  let pollCount = 0;
  let lastPollAt = 0;
  let hiddenSince = null;
  const simulation = new Proxy({}, { get: (_, key) => getContext().simulation[key], set: (_, key, value) => { getContext().simulation[key] = value; return true; } });
  const activePolicy = new Proxy({}, { get: (_, key) => getContext().activePolicy?.[key] });
  const data = new Proxy({}, { get: (_, key) => getContext().data?.[key] });
  // 目标点始终取地面平面（z=0）的交点，视线越过障碍物时也能落到地面。
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

  function updateControls() {
    const [vx, vy, yaw] = simulation.command;
    ["commandSpeedVxValue", "commandSpeedVyValue", "commandSpeedYawValue"].forEach((id, index) => {
      const unit = index === 2 ? "rad/s" : "m/s";
      $(id).textContent = `${controllerState.commandSpeed[index].toFixed(2)} ${unit}`;
    });
    const keyboardActive = controllerState.keyboardKeys.size > 0;
    const joystickActive = Math.abs(controllerState.joystick.left.x) > .001 || Math.abs(controllerState.joystick.left.y) > .001 || Math.abs(controllerState.joystick.right.x) > .001;
    $("controlSource").textContent = keyboardActive
      ? tr("键盘 · 满幅")
      : gamepadConnected
        ? `${gamepadLabel || tr("手柄")} · ${gamepadActing ? tr("摇杆中") : tr("已连接")}`
        : joystickActive ? tr("虚拟摇杆 · 线性") : tr("待命");
    syncJoystickVisuals();
    $("leftJoystickValue").textContent = `vx ${vx.toFixed(2)} · vy ${vy.toFixed(2)}`;
    $("rightJoystickValue").textContent = `ω ${yaw.toFixed(2)}`;
  }

  function configureCommandControls() {
    if (!getContext().activePolicy) return;
    const controls = [
      ["commandSpeedVx", activePolicy.commandRanges.vx],
      ["commandSpeedVy", activePolicy.commandRanges.vy],
      ["commandSpeedYaw", activePolicy.commandRanges.yaw],
    ];
    controls.forEach(([id, [min, max]], index) => {
      const input = $(id);
      const maxSpeed = Math.max(Math.abs(min), Math.abs(max));
      input.min = "0";
      input.step = "0.01";
      const defaultSpeed = Math.min(activePolicy.commandDefaults?.[index] ?? maxSpeed, maxSpeed);
      // maxSpeed 为 0 表示该策略不接收这条速度指令：max 写 0，aria 说明不可用，
      // 否则读屏软件会念"0 到 1"。
      input.max = String(maxSpeed || 0);
      input.value = String(defaultSpeed);
      input.disabled = maxSpeed === 0;
      input.setAttribute("aria-valuetext", maxSpeed === 0 ? tr("该策略不接收速度指令") : tr("0 到 {0}", maxSpeed));
      controllerState.commandSpeed[index] = defaultSpeed;
    });
  }

  function keyboardAxis(index) {
    const keys = controllerState.keyboardKeys;
    if (index === 0) {
      if (keys.has("w") || keys.has("arrowup")) return 1;
      if (keys.has("s") || keys.has("arrowdown")) return -1;
    } else if (index === 1) {
      if (keys.has("a") || keys.has("arrowleft")) return 1;
      if (keys.has("d") || keys.has("arrowright")) return -1;
    } else {
      if (keys.has("q")) return 1;
      if (keys.has("e")) return -1;
    }
    return null;
  }

  function inputAxis(index) {
    const keyboard = keyboardAxis(index);
    if (keyboard !== null) return keyboard;
    if (gamepadConnected) return index === 0 ? -controllerState.joystick.left.y : index === 1 ? -controllerState.joystick.left.x : -controllerState.joystick.right.x;
    if (index === 0) return -controllerState.joystick.left.y;
    if (index === 1) return -controllerState.joystick.left.x;
    return -controllerState.joystick.right.x;
  }

  function pollGamepad({ silent = false } = {}) {
    pollCount += 1;
    lastPollAt = performance.now();
    const pad = pickGamepad(navigator.getGamepads?.() || [], lastGamepadKey, GAMEPAD_ID_HINT);
    const now = performance.now();
    if (!pad) {
      if (!gamepadMissingSince) gamepadMissingSince = now;
      // 掉线宽限：短于一秒的空档（接收器休眠、重连握手）继续沿用上一帧输入
      if (gamepadConnected && now - gamepadMissingSince > GAMEPAD_LOST_GRACE_MS) {
        gamepadConnected = false;
        gamepadActing = false;
        controllerState.joystick.left.x = controllerState.joystick.left.y = 0;
        controllerState.joystick.right.x = 0;
        recomputeCommand();
        if (!silent && !document.hidden) setNotice(tr("手柄已断开，指令已归零。"));
      }
      return;
    }
    gamepadMissingSince = 0;
    const key = gamepadKey(pad);
    if (key !== lastGamepadKey) {
      lastGamepadKey = key;
      lastGamepadSnapshot = { id: pad.id, mapping: pad.mapping, index: pad.index, axes: pad.axes.length };
    }
    if (!gamepadConnected) {
      gamepadConnected = true;
      const platform = platformSignature();
      if (!silent && !document.hidden) {
        setNotice(tr("{0}已连接（{1} · {2}）：左摇杆移动，右摇杆转身。", gamepadLabel || tr("手柄"), platform.os, platform.browser));
      }
    }
    // 按平台/映射推断轴位：DirectInput 手柄的扳机是轴 2，不能当右摇杆用
    if (key !== resolvedLayoutKey || !resolvedLayout) {
      resolvedLayout = stickLayout(pad, layoutOverride());
      resolvedLayoutKey = key;
    }
    const layout = resolvedLayout;
    controllerState.joystick.left.x = readStick(pad, layout.leftX, layout.deadZone);
    controllerState.joystick.left.y = readStick(pad, layout.leftY, layout.deadZone);
    controllerState.joystick.right.x = readStick(pad, layout.rightX, layout.deadZone);
    gamepadLabel = describeGamepad(pad);
    // 手柄是否正在给输入：摇杆出死区或任意键按下。只在状态翻转时上报，
    // 避免每帧都去重算画质档；上报后 OSD 的「输入」才会切换成「手柄」。
    const acting = Math.abs(controllerState.joystick.left.x) > .02
      || Math.abs(controllerState.joystick.left.y) > .02
      || Math.abs(controllerState.joystick.right.x) > .02
      || (pad.buttons || []).some((button) => button?.pressed);
    if (acting !== gamepadActing) {
      gamepadActing = acting;
      if (acting) onGamepadActivity?.();
    }
    recomputeCommand();
  }

  // 调试用：把浏览器实际看到的手柄暴露出来（id / mapping / 摇杆值）
  function gamepadInfo() {
    const pad = pickGamepad(navigator.getGamepads?.() || [], lastGamepadKey, GAMEPAD_ID_HINT);
    return {
      connected: gamepadConnected,
      lastKey: lastGamepadKey,
      lastPad: lastGamepadSnapshot,
      exposed: (navigator.getGamepads?.() || []).filter(Boolean).length,
      polling: {
        count: pollCount,
        lastPollAgeMs: lastPollAt ? Math.round(performance.now() - lastPollAt) : null,
        hiddenPolling: Boolean(hiddenPoller),
        hiddenForMs: hiddenSince ? Math.round(performance.now() - hiddenSince) : null,
        documentHidden: document.hidden,
      },
      label: gamepadLabel,
      acting: gamepadActing,
      platform: platformSignature(),
      layout: pad ? (resolvedLayout || stickLayout(pad, layoutOverride())) : null,
      layoutOverride: layoutOverride(),
      pad: pad ? {
        index: pad.index,
        id: pad.id,
        mapping: pad.mapping,
        axes: Array.from(pad.axes || []).map((value) => Number(value.toFixed(3))),
        buttons: pad.buttons?.length ?? 0,
        buttonsPressed: Array.from(pad.buttons || []).map((button, i) => (button.pressed ? i : null)).filter((i) => i !== null),
      } : null,
    };
  }

  function hasManualWalkInput() {
    return controllerState.keyboardKeys.size > 0
      || Math.abs(controllerState.joystick.left.x) > .08
      || Math.abs(controllerState.joystick.left.y) > .08
      || Math.abs(controllerState.joystick.right.x) > .08;
  }

  function robotHeading() {
    const [w, x, y, z] = data.qpos.slice(3, 7);
    return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  }

  function canUsePointNavigation() {
    return Boolean(getContext().data && supportsPointNavigation(getContext().activePolicy));
  }

  // 目标不是所有策略都能精确走到（低速跟踪有静差）：距离连续 2 s 不再变近就当作到了，
  // 否则指示点会一直在那儿、指令一直蠕动。
  let walkProgress = { best: Infinity, since: 0 };

  function clearWalkTarget() {
    walkTarget = null;
    walkTargetMarker.visible = false;
    walkProgress = { best: Infinity, since: 0 };
  }

  function setWalkTarget(event) {
    if (event.button !== 0 || !getContext().data) return;
    updatePointer(event);
    // 早退时如果还有旧目标在跑，提示必须说清"它仍在往旧点走"，否则界面和实际行为对不上。
    const tail = () => (walkTarget ? tr("（还在走向上一个目标，Esc 可取消）") : "");
    if (raycaster.intersectObject(robot, true).length) {
      setNotice(tr("双击机器人本体没用，它不会挪窝；拖动是推它一下，双击空地才是让它走过去。{0}", tail()), false);
      return;
    }
    // 先打地形与障碍表面：点在障碍物/台阶/坡道顶上时，指示落在该表面上；
    // 都没打中（点在场地外或天空）时退回地面平面。
    // 只认网格：棱线（LineSegments）只是给眼睛看的装饰，而 three 的线段拾取阈值默认 1 m——
    // 射线从任意一条棱 1 m 以内经过就算"命中"，落点被劫持到那条棱上（点在障碍顶面，目标却落在旁边的棱上，
    // 地面同理）。球网标了 pickThrough：它只挡球不挡机器人，点穿过去落到网后的地面更符合直觉。
    const pickables = [];
    terrainVisual.traverse((node) => { if (node.isMesh && !node.userData.pickThrough) pickables.push(node); });
    const surface = pickables.length ? raycaster.intersectObjects(pickables, false)[0] : null;
    const point = surface ? surface.point.clone() : raycaster.ray.intersectPlane(groundPlane, new THREE.Vector3());
    if (!point) {
      setNotice(tr("这里点不到，请点地面、坡道或台阶。{0}", tail()), true);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    // 先判策略：动作跟踪模式下没有速度指令，限幅滑块也是禁用态，
    // 这时再报"把限幅调大"就是让人去做一件做不到的事。
    if (!canUsePointNavigation()) {
      setNotice(tr("当前是「全身动作跟踪」，不接受点击导航。先在顶部换成「速度跟踪」。{0}", tail()), true);
      return;
    }
    // vx 限幅为 0 时前进指令恒为 0，设了目标也只会原地转圈，直接说清楚。
    // 注意：限幅是滑块当前值（controllerState.commandSpeed[0]），不是 commandRanges 的上界。
    if (controllerState.commandSpeed[0] < 0.02) {
      setNotice(tr("vx 上限是 0，机器人走不了。先把「控制」里的 vx 限幅调大。{0}", tail()), true);
      return;
    }
    const limitX = TERRAIN_AREA.x - .5;
    const limitY = TERRAIN_AREA.y - .5;
    const targetX = THREE.MathUtils.clamp(point.x, -limitX, limitX);
    const targetY = THREE.MathUtils.clamp(point.y, -limitY, limitY);
    const clamped = Math.abs(point.x - targetX) > 1e-6 || Math.abs(point.y - targetY) > 1e-6;
    walkTarget = { x: targetX, y: targetY };
    walkProgress = { best: Infinity, since: 0 };
    walkTargetMarker.position.set(targetX, targetY, Math.max(0, point.z) + .012);
    walkTargetMarker.scale.setScalar(1);
    walkTargetMarker.visible = true;
    if (!simulation.running) {
      startSimulation();
    }
    recomputeCommand();
    setNotice(clamped
      ? tr("点到了场地外，目标已挪到边界内；按键或摇杆随时接管。")
      : tr("已设为目标，Esc 可取消；按键或摇杆随时接管。"), false);
  }

  function recomputeCommand() {
    if (!getContext().activePolicy) return;
    if (walkTarget && (!canUsePointNavigation() || hasManualWalkInput())) {
      clearWalkTarget();
      setNotice(tr("已切回手动。"), false);
    }
    if (walkTarget && activePolicy?.taskType === "velocity") {
      const yaw = robotHeading();
      const result = walkingCommand({
        x: data.qpos[0], y: data.qpos[1], yaw,
        targetX: walkTarget.x, targetY: walkTarget.y,
        speed: controllerState.commandSpeed[0], yawSpeed: controllerState.commandSpeed[2],
        minForward: activePolicy.navMinForward ?? 0,
      });
      const now = performance.now();
      // 原地转向（或还没加速起来）时距离本来就不会变小，不能算停滞：
      // 否则转个 90 度就被判"到了"。只有"已经对准且在给前进指令"才计时。
      const turning = Math.abs(result.yaw) > 0.3 || result.vx <= 0.02;
      if (turning) {
        walkProgress = { best: Math.min(walkProgress.best, result.distance), since: now };
      } else if (result.distance < walkProgress.best - 0.02) {
        walkProgress = { best: result.distance, since: now };
      }
      const stalled = walkProgress.since && now - walkProgress.since > 4000;
      if (result.arrived || stalled) {
        clearWalkTarget();
        simulation.command.fill(0);
        setNotice(tr("已到达。"), false);
      } else {
        simulation.command[0] = THREE.MathUtils.clamp(result.vx, ...activePolicy.commandRanges.vx);
        simulation.command[1] = THREE.MathUtils.clamp(result.vy, ...activePolicy.commandRanges.vy);
        simulation.command[2] = THREE.MathUtils.clamp(result.yaw, ...activePolicy.commandRanges.yaw);
      }
      updateControls();
      return;
    }
    ["vx", "vy", "yaw"].forEach((key, index) => {
      const [min, max] = activePolicy.commandRanges[key];
      const value = inputAxis(index) * controllerState.commandSpeed[index];
      simulation.command[index] = THREE.MathUtils.clamp(value, min, max);
    });
    updateControls();
  }

  function keyboardJoystickPosition(stickKey) {
    const state = controllerState.joystick[stickKey];
    if (stickKey === "left") {
      const vx = keyboardAxis(0);
      const vy = keyboardAxis(1);
      return {
        x: vy === null ? state.x : -vy,
        y: vx === null ? state.y : -vx,
      };
    }
    const yaw = keyboardAxis(2);
    return { x: yaw === null ? state.x : -yaw, y: state.y };
  }

  function renderJoystickPosition(stickKey) {
    const mount = $(stickKey === "left" ? "leftJoystick" : "rightJoystick");
    const base = mount.querySelector(".joystick-base");
    const knob = mount.querySelector(".joystick-knob");
    const { x, y } = keyboardJoystickPosition(stickKey);
    mount.classList.toggle("is-active", Math.hypot(x, y) > .05);
    const radius = Math.max(1, base.getBoundingClientRect().width / 2 - knob.offsetWidth / 2 - 3);
    knob.style.left = `calc(50% + ${x * radius}px)`;
    knob.style.top = `calc(50% + ${y * radius}px)`;
  }

  function syncJoystickVisuals() {
    renderJoystickPosition("left");
    renderJoystickPosition("right");
  }

  function installJoystick(id, stickKey) {
    const mount = $(id);
    const base = mount.querySelector(".joystick-base");
    const knob = mount.querySelector(".joystick-knob");
    let pointerId = null;

    const setPosition = (event) => {
      const bounds = base.getBoundingClientRect();
      const radius = Math.max(1, bounds.width / 2 - knob.offsetWidth / 2 - 3);
      let x = event.clientX - (bounds.left + bounds.width / 2);
      let y = event.clientY - (bounds.top + bounds.height / 2);
      const length = Math.hypot(x, y);
      if (length > radius) {
        x = x / length * radius;
        y = y / length * radius;
      }
      // 中心死区：拇指落点抖动不会变成微小移动指令。
      if (Math.hypot(x, y) < radius * .12) { x = 0; y = 0; }
      const state = controllerState.joystick[stickKey];
      state.x = x / radius;
      state.y = y / radius;
      renderJoystickPosition(stickKey);
      recomputeCommand();
    };

    const release = (event) => {
      if (pointerId !== event.pointerId) return;
      pointerId = null;
      controllerState.joystick[stickKey].x = 0;
      controllerState.joystick[stickKey].y = 0;
      renderJoystickPosition(stickKey);
      if (mount.hasPointerCapture(event.pointerId)) mount.releasePointerCapture(event.pointerId);
      recomputeCommand();
    };

    // 只有圆盘本体响应按下；标签/数值条区域不再误触发摇杆。
    base.addEventListener("pointerdown", (event) => {
      if (pointerId !== null) return;
      pointerId = event.pointerId;
      mount.setPointerCapture(pointerId);
      setPosition(event);
      event.preventDefault();
    });
    mount.addEventListener("pointermove", (event) => {
      if (pointerId !== event.pointerId) return;
      setPosition(event);
      event.preventDefault();
    });
    mount.addEventListener("pointerup", release);
    mount.addEventListener("pointercancel", release);
  }

  function resetJoysticks() {
    for (const [key, stick] of Object.entries(controllerState.joystick)) {
      stick.x = 0;
      stick.y = 0;
    }
    syncJoystickVisuals();
  }

  function installKeyboardControl() {
    const supportedKeys = new Set(["q", "w", "e", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"]);
    const isTyping = (target) => target?.isContentEditable || target?.tagName === "TEXTAREA" || target?.tagName === "SELECT" || (target?.tagName === "INPUT" && !["button", "checkbox", "radio"].includes(target.type));
    window.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (!supportedKeys.has(key) || isTyping(event.target)) return;
      controllerState.keyboardKeys.add(key);
      event.preventDefault();
      // 暂停态（例如切走标签页自动暂停）下按键盘不该"没反应"：先恢复运行。
      if (!getContext().simulation.running) startSimulation();
      recomputeCommand();
    });
    window.addEventListener("keyup", (event) => {
      const key = event.key.toLowerCase();
      if (!supportedKeys.has(key)) return;
      controllerState.keyboardKeys.delete(key);
      event.preventDefault();
      recomputeCommand();
    });
    window.addEventListener("blur", () => {
      if (!controllerState.keyboardKeys.size) return;
      controllerState.keyboardKeys.clear();
      recomputeCommand();
    });
  }

  // 后台保活：页面隐藏时用独立定时器继续调 getGamepads()，让浏览器不把手柄丢掉
  function startHiddenPolling() {
    if (hiddenPoller) return;
    hiddenSince = performance.now();
    hiddenPoller = setInterval(() => pollGamepad({ silent: true }), HIDDEN_POLL_MS);
  }

  function stopHiddenPolling() {
    if (!hiddenPoller) return;
    clearInterval(hiddenPoller);
    hiddenPoller = null;
    hiddenSince = null;
  }

  // 回到前台：立刻重扫一次，并把掉线防抖计时清零——
  // 否则后台那几分钟会被当成"已经断开很久"，一回来就先闪一条断开提示。
  function rescanOnReturn() {
    stopHiddenPolling();
    gamepadMissingSince = 0;
    pollGamepad();
  }

  // 事件只当"立刻轮询一次"的触发器：状态判定统一交给 pollGamepad 的防抖逻辑，
  // 否则 Chrome 偶发的 connected/disconnected 抖动会让手柄时有时无。
  // 生产构建也暴露：用户自己就能在控制台打印手柄状态，方便反馈
  try {
    globalThis.simulatorGamepadInfo = () => gamepadInfo();
  } catch { /* 非浏览器环境忽略 */ }

  window.addEventListener("gamepadconnected", () => { gamepadMissingSince = 0; pollGamepad(); });
  window.addEventListener("gamepaddisconnected", () => { pollGamepad(); });
  window.addEventListener("focus", rescanOnReturn);
  window.addEventListener("pageshow", rescanOnReturn);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) startHiddenPolling();
    else rescanOnReturn();
  });

  [["commandSpeedVx", 0], ["commandSpeedVy", 1], ["commandSpeedYaw", 2]].forEach(([id, index]) => {
    $(id).oninput = (event) => {
      controllerState.commandSpeed[index] = Number(event.target.value);
      recomputeCommand();
    };
    // 指针拖完滑块后释放焦点，否则焦点留在 range 上会吞掉 WASD；键盘 Tab 调节不受影响。
    $(id).addEventListener("pointerup", (event) => event.currentTarget.blur());
  });
    return {
      configureCommandControls, pollGamepad, gamepadInfo, recomputeCommand, resetJoysticks, clearWalkTarget, setWalkTarget,
      get walkTarget() { return walkTarget; },
      controllerState,
      install() { installJoystick("leftJoystick", "left"); installJoystick("rightJoystick", "right"); installKeyboardControl(); },
    };
  }
