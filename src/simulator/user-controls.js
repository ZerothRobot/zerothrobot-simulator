// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    管理键盘、手柄、虚拟摇杆、速度命令和地面目标导航。
 *    仿真状态与 Three.js 场景通过上下文读取器和回调访问。
 */

import { walkingCommand } from "./walk-target.js";
import { supportsPointNavigation } from "./policy-selection.js";

export function createUserControls({ $, THREE, terrainState, TERRAIN_AREA, getContext, setNotice, startSimulation, updatePointer, raycaster, view, robot, walkTargetMarker, terrainVisual }) {
  const controllerState = { commandSpeed: [1, 1, 1], keyboardKeys: new Set(), joystick: { left: { x: 0, y: 0 }, right: { x: 0, y: 0 } } };
  let gamepadConnected = false, walkTarget = null;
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
    $("controlSource").textContent = keyboardActive ? "键盘 · 满幅" : gamepadConnected ? "Xbox · 已连接" : joystickActive ? "虚拟摇杆 · 线性" : "待命";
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
      input.max = String(maxSpeed || 1);
      input.value = String(defaultSpeed);
      input.disabled = maxSpeed === 0;
      input.setAttribute("aria-valuetext", `0 到 ${maxSpeed}`);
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

  function pollGamepad() {
    const pad = (navigator.getGamepads?.() || []).find((item) => item?.connected && item.mapping === "standard");
    const connected = Boolean(pad);
    if (!connected) {
      if (gamepadConnected) {
        gamepadConnected = false;
        controllerState.joystick.left.x = controllerState.joystick.left.y = 0;
        controllerState.joystick.right.x = 0;
        recomputeCommand();
      }
      return;
    }
    gamepadConnected = true;
    const axis = (index) => Math.abs(pad.axes[index] || 0) < .14 ? 0 : pad.axes[index];
    controllerState.joystick.left.x = axis(0);
    controllerState.joystick.left.y = axis(1);
    controllerState.joystick.right.x = axis(2);
    recomputeCommand();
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

  function clearWalkTarget() {
    walkTarget = null;
    walkTargetMarker.visible = false;
  }

  function setWalkTarget(event) {
    if (event.button !== 0 || !getContext().data) return;
    updatePointer(event);
    if (raycaster.intersectObject(robot, true).length) return;
    // 先打地形与障碍表面：点在障碍物/台阶/坡道顶上时，指示落在该表面上；
    // 都没打中（点在场地外或天空）时退回地面平面。
    const surface = raycaster.intersectObjects(terrainVisual.children, true)[0];
    const point = surface ? surface.point.clone() : raycaster.ray.intersectPlane(groundPlane, new THREE.Vector3());
    if (!point) return;
    event.preventDefault();
    event.stopPropagation();
    if (!canUsePointNavigation()) {
      setNotice("点击导航需要速度指令策略；当前策略是动作跟踪，请先在顶部切换策略。", true);
      return;
    }
    const targetX = THREE.MathUtils.clamp(point.x, -TERRAIN_AREA.x + .5, TERRAIN_AREA.x - .5);
    const targetY = THREE.MathUtils.clamp(point.y, -TERRAIN_AREA.x + .5, TERRAIN_AREA.x - .5);
    walkTarget = { x: targetX, y: targetY };
    walkTargetMarker.position.set(targetX, targetY, Math.max(0, point.z) + .012);
    walkTargetMarker.scale.setScalar(1);
    walkTargetMarker.visible = true;
    if (!simulation.running) {
      startSimulation();
    }
    recomputeCommand();
    setNotice("已设定行走目标；按键、摇杆或手柄输入可接管控制。", false);
  }

  function recomputeCommand() {
    if (!getContext().activePolicy) return;
    if (walkTarget && (!canUsePointNavigation() || hasManualWalkInput())) {
      clearWalkTarget();
      setNotice("自动行走已取消。", false);
    }
    if (walkTarget && activePolicy?.taskType === "velocity") {
      const yaw = robotHeading();
      const result = walkingCommand({
        x: data.qpos[0], y: data.qpos[1], yaw,
        targetX: walkTarget.x, targetY: walkTarget.y,
        speed: controllerState.commandSpeed[0], yawSpeed: controllerState.commandSpeed[2],
      });
      if (result.arrived) {
        clearWalkTarget();
        simulation.command.fill(0);
        setNotice("已到达目标位置。", false);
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

  window.addEventListener("gamepadconnected", () => { gamepadConnected = true; recomputeCommand(); setNotice("Xbox 手柄已连接；左摇杆控制移动，右摇杆控制转向。"); });
  window.addEventListener("gamepaddisconnected", () => { gamepadConnected = false; resetJoysticks(); recomputeCommand(); setNotice("手柄已断开，运动指令已归零。"); });

  [["commandSpeedVx", 0], ["commandSpeedVy", 1], ["commandSpeedYaw", 2]].forEach(([id, index]) => {
    $(id).oninput = (event) => {
      controllerState.commandSpeed[index] = Number(event.target.value);
      recomputeCommand();
    };
    // 指针拖完滑块后释放焦点，否则焦点留在 range 上会吞掉 WASD；键盘 Tab 调节不受影响。
    $(id).addEventListener("pointerup", (event) => event.currentTarget.blur());
  });
    return {
      configureCommandControls, pollGamepad, recomputeCommand, resetJoysticks, clearWalkTarget, setWalkTarget,
      get walkTarget() { return walkTarget; },
      controllerState,
      install() { installJoystick("leftJoystick", "left"); installJoystick("rightJoystick", "right"); installKeyboardControl(); },
    };
  }
