// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    "物理透镜"：把仿真内部受力画回场景里——机身半透明化，足底接触力画成箭头，
 *    质心画成标记点并垂一条线到地面，同时给出几个关键力学读数。
 *
 * 背景：
 *    遥测面板里的数字要靠人脑去和画面对应；把力直接画在接触点上，
 *    "为什么这一步踩空了 / 为什么被推倒" 就能一眼看出来。
 *    同一套场景、两种镜头：影棚（看外观）与物理（看内力）。
 *
 * 数据来源：
 *    data.ncon / data.contact[i].{pos,frame,geom1,geom2,efc_address,dim} + data.efc_force（换算见 contact-force.js）；
 *    质心由 body_mass 与 xipos 加权求得（排除 world 与足球）。
 */

import * as THREE from "three";
import { contactForceInFrame } from "./contact-force.js";

const FORCE_COLOR = 0x147984;
const FORCE_GLOW_COLOR = 0x6ad5e1;
const COM_COLOR = 0x15343b;
const MAX_ARROWS = 12;
const LABEL_ARROWS = 2;
const SHAFT_RADIUS = .0048;
const HEAD_RADIUS = .017;
const HEAD_LENGTH = .042;
// 箭头长度按"占体重比例"归一：静站时两只脚各约一半体重，长度稳定在 0.16 m 上下，
// 换成 3 kg 的小机器人或 60 kg 的大机器人都不用再调参数。
const LENGTH_PER_WEIGHT = .32;
const MIN_LENGTH = .04;
const MAX_LENGTH = .8;
const GHOST_OPACITY = .36;
// 接触数据读数节流（30 Hz）：data.contact 每读一次都要跨 WASM 建句柄并手动 delete。
const SAMPLE_INTERVAL_MS = 33;
const UP = new THREE.Vector3(0, 1, 0);
const Z_UP = new THREE.Vector3(0, 0, 1);

const BALL_BODY = "soccer_ball";

function makeLabel(initial = "") {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 72;
  const context = canvas.getContext("2d");
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({
    map: texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(.112, .0315, 1);
  sprite.center.set(.5, 0);
  sprite.renderOrder = 34;
  let current = "";
  let dark = false;
  const draw = () => {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.beginPath();
    context.roundRect(24, 8, 208, 50, 12);
    context.fillStyle = dark ? "rgba(6, 17, 22, .88)" : "rgba(248, 252, 252, .88)";
    context.fill();
    context.strokeStyle = dark ? "rgba(142, 232, 242, .42)" : "rgba(20, 121, 132, .24)";
    context.lineWidth = 2;
    context.stroke();
    context.fillStyle = dark ? "#e8fdff" : "#17515a";
    context.font = '500 29px "IBM Plex Mono", monospace';
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(current, 128, 34);
    texture.needsUpdate = true;
  };
  const setText = (text) => {
    if (text === current) return;
    current = text;
    draw();
  };
  const setDark = (next) => {
    const value = Boolean(next);
    if (dark === value) return;
    dark = value;
    draw();
  };
  setText(initial);
  return { sprite, setText, setDark };
}

/**
 * @param {object} options
 * @param {THREE.Scene} options.scene
 * @param {() => THREE.Object3D | null} options.getRobot 当前机器人根节点
 * @param {() => ({mujoco: any, model: any, data: any} | null)} options.getContext
 */
export function createPhysicsLens({ scene, getRobot, getContext }) {
  const group = new THREE.Group();
  group.name = "physics-lens";
  group.visible = false;
  scene.add(group);

  // 单位几何：底面在原点、沿 +y 生长，摆放时只缩放。
  const shaftGeometry = new THREE.CylinderGeometry(1, 1, 1, 12, 1, false);
  shaftGeometry.translate(0, .5, 0);
  const headGeometry = new THREE.ConeGeometry(1, 1, 16);
  headGeometry.translate(0, .5, 0);
  // 深青核心保证白底可读性，浅青外层形成轻微辉光；不做昂贵的后处理泛光。
  const forceMaterial = new THREE.MeshBasicMaterial({
    color: FORCE_COLOR, depthTest: false, depthWrite: false, toneMapped: false,
  });
  const forceGlowMaterial = new THREE.MeshBasicMaterial({
    color: FORCE_GLOW_COLOR, depthTest: false, depthWrite: false, transparent: true, opacity: .24, toneMapped: false,
  });
  const contactMaterial = new THREE.MeshBasicMaterial({
    color: FORCE_COLOR, depthTest: false, depthWrite: false, transparent: true, opacity: .62, side: THREE.DoubleSide, toneMapped: false,
  });
  const comMaterial = new THREE.MeshBasicMaterial({ color: COM_COLOR, depthTest: false, depthWrite: false, toneMapped: false });
  const comHaloMaterial = new THREE.MeshBasicMaterial({
    color: FORCE_GLOW_COLOR, depthTest: false, depthWrite: false, transparent: true, opacity: .25, toneMapped: false,
  });
  const stemMaterial = new THREE.LineDashedMaterial({
    color: FORCE_COLOR, depthTest: false, depthWrite: false, transparent: true, opacity: .64,
    dashSize: .025, gapSize: .017, toneMapped: false,
  });

  const arrows = [];
  const contactRings = [];
  const contactGeometry = new THREE.RingGeometry(.018, .024, 40);
  for (let index = 0; index < MAX_ARROWS; index += 1) {
    const arrow = new THREE.Group();
    const glowShaft = new THREE.Mesh(shaftGeometry, forceGlowMaterial);
    const glowHead = new THREE.Mesh(headGeometry, forceGlowMaterial);
    const shaft = new THREE.Mesh(shaftGeometry, forceMaterial);
    const head = new THREE.Mesh(headGeometry, forceMaterial);
    const label = makeLabel();
    label.sprite.center.set(-.25, .5);
    glowShaft.renderOrder = 29;
    glowHead.renderOrder = 29;
    shaft.renderOrder = 30;
    head.renderOrder = 30;
    arrow.add(glowShaft, glowHead, shaft, head, label.sprite);
    arrow.visible = false;
    group.add(arrow);
    arrows.push({ arrow, glowShaft, glowHead, shaft, head, label });
    const ring = new THREE.Mesh(contactGeometry, contactMaterial);
    ring.renderOrder = 28;
    ring.visible = false;
    group.add(ring);
    contactRings.push(ring);
  }

  const comHalo = new THREE.Mesh(new THREE.SphereGeometry(.027, 18, 12), comHaloMaterial);
  comHalo.renderOrder = 31;
  const comMarker = new THREE.Mesh(new THREE.SphereGeometry(.012, 18, 12), comMaterial);
  comMarker.renderOrder = 32;
  const stemGeometry = new THREE.BufferGeometry();
  stemGeometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 1], 3));
  const comStem = new THREE.Line(stemGeometry, stemMaterial);
  comStem.renderOrder = 29;
  const comGround = new THREE.Mesh(new THREE.RingGeometry(.022, .028, 40), contactMaterial);
  comGround.renderOrder = 28;
  const comLabel = makeLabel("COM");
  comLabel.sprite.scale.set(.078, .022, 1);
  group.add(comHalo, comMarker, comStem, comGround, comLabel.sprite);
  for (const node of [comHalo, comMarker, comStem, comGround, comLabel.sprite]) node.visible = false;

  const force = new Float64Array(6);
  const direction = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const stats = { vertical: 0, max: 0, contacts: 0, comHeight: 0, weight: 0 };
  const contactSamples = [];
  const contactGroups = new Map();
  let enabled = false;
  let darkTheme = false;
  let cachedModel = null;
  let ballBodyId = -1;
  let lastSample = 0;

  function isRobotBody(bodyId) {
    return bodyId !== 0 && bodyId !== ballBodyId;
  }

  function refreshBallBody(model) {
    if (model === cachedModel) return;
    cachedModel = model;
    ballBodyId = -1;
    try {
      const id = model.body(BALL_BODY)?.id;
      if (Number.isInteger(id)) ballBodyId = id;
    } catch {
      // 非足球场景没有这个 body：保持 -1，"除 world 外的都是机器人"依然成立。
    }
  }

  function placeArrow(entry, ring, point, vector, length, magnitude, showLabel) {
    entry.arrow.position.copy(point);
    entry.arrow.quaternion.setFromUnitVectors(UP, vector);
    const headLength = Math.min(HEAD_LENGTH, length * .5);
    const shaftLength = Math.max(length - headLength, 1e-4);
    entry.shaft.scale.set(SHAFT_RADIUS, shaftLength, SHAFT_RADIUS);
    entry.head.position.set(0, shaftLength, 0);
    entry.head.scale.set(HEAD_RADIUS, headLength, HEAD_RADIUS);
    entry.glowShaft.scale.set(SHAFT_RADIUS * 2.4, shaftLength, SHAFT_RADIUS * 2.4);
    entry.glowHead.position.set(0, shaftLength, 0);
    entry.glowHead.scale.set(HEAD_RADIUS * 1.8, headLength * 1.08, HEAD_RADIUS * 1.8);
    entry.label.sprite.position.set(0, length * .58, 0);
    entry.label.sprite.visible = showLabel;
    if (showLabel) entry.label.setText(`${Math.round(magnitude)} N`);
    entry.arrow.visible = true;
    ring.position.copy(point).addScaledVector(vector, .001);
    ring.quaternion.setFromUnitVectors(Z_UP, vector);
    ring.visible = true;
  }

  function hideArrows(from = 0) {
    for (let index = from; index < arrows.length; index += 1) {
      arrows[index].arrow.visible = false;
      contactRings[index].visible = false;
    }
  }

  /**
   * 烟灰半透明本体 + 菲涅尔轮廓光。只包裹现有材质的编译钩子，
   * 保留外观规则的配色 shader；关闭时连颜色、透明度和编译钩子一起恢复。
   */
  function applyGhost(on) {
    const robot = getRobot();
    if (!robot) return;
    robot.traverse((node) => {
      if (!node.isMesh || !node.material) return;
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) {
        if (on) {
          if (material.userData.lensGhost) continue;
          const base = {
            transparent: material.transparent, opacity: material.opacity, depthWrite: material.depthWrite,
            color: material.color?.clone(), emissive: material.emissive?.clone(),
            emissiveIntensity: material.emissiveIntensity, roughness: material.roughness,
            metalness: material.metalness, envMapIntensity: material.envMapIntensity,
            onBeforeCompile: material.onBeforeCompile, customProgramCacheKey: material.customProgramCacheKey,
          };
          material.userData.lensGhost = base;
          material.transparent = true;
          material.opacity = darkTheme ? .28 : GHOST_OPACITY;
          material.depthWrite = true;
          material.color?.set(darkTheme ? 0x80959d : 0x3e4b50);
          material.emissive?.set(darkTheme ? 0x16282e : 0x0b1417);
          if ("emissiveIntensity" in material) material.emissiveIntensity = .12;
          if ("roughness" in material) material.roughness = .48;
          if ("metalness" in material) material.metalness = .08;
          if ("envMapIntensity" in material) material.envMapIntensity = .35;
          if (material.isMeshStandardMaterial) {
            material.onBeforeCompile = function (shader, renderer) {
              base.onBeforeCompile?.call(this, shader, renderer);
              shader.fragmentShader = shader.fragmentShader.replace(
                "#include <opaque_fragment>",
                `
                float lensFresnel = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 2.35);
                outgoingLight = mix(outgoingLight, vec3(0.040, 0.055, 0.060), 0.44);
                outgoingLight += vec3(0.56, 0.78, 0.82) * lensFresnel * 1.05;
                #include <opaque_fragment>
                `,
              );
            };
            material.customProgramCacheKey = function () {
              return `${base.customProgramCacheKey?.call(this) || this.type}|physics-lens-rim-v1`;
            };
          }
          material.needsUpdate = true;
        } else if (material.userData.lensGhost) {
          const base = material.userData.lensGhost;
          material.transparent = base.transparent;
          material.opacity = base.opacity;
          material.depthWrite = base.depthWrite;
          if (base.color && material.color) material.color.copy(base.color);
          if (base.emissive && material.emissive) material.emissive.copy(base.emissive);
          if ("emissiveIntensity" in material) material.emissiveIntensity = base.emissiveIntensity;
          if ("roughness" in material) material.roughness = base.roughness;
          if ("metalness" in material) material.metalness = base.metalness;
          if ("envMapIntensity" in material) material.envMapIntensity = base.envMapIntensity;
          material.onBeforeCompile = base.onBeforeCompile;
          material.customProgramCacheKey = base.customProgramCacheKey;
          material.userData.lensGhost = null;
          material.needsUpdate = true;
        }
      }
    });
  }

  function update() {
    if (!enabled) return;
    // 换肤/换机器人会重建材质：每帧补一次半透明标记，保证新材质也进透镜状态。
    applyGhost(true);
    // data.contact 是"取值即拷贝"的桥接对象：每帧新建/销毁一堆句柄既慢又容易漏 delete，
    // 所以读数节流到 30 Hz，箭头在两次读数之间保持不动。
    const now = performance.now();
    if (now - lastSample < SAMPLE_INTERVAL_MS) return;
    lastSample = now;
    const context = getContext();
    if (!context?.model || !context?.data) {
      hideArrows();
      return;
    }
    const { model, data } = context;
    refreshBallBody(model);

    // 质心与体重：排除 world（地形/空气墙/球门）与足球。
    let mass = 0, cx = 0, cy = 0, cz = 0;
    for (let body = 1; body < model.nbody; body += 1) {
      if (body === ballBodyId) continue;
      const bodyMass = model.body_mass[body];
      if (!(bodyMass > 0)) continue;
      mass += bodyMass;
      cx += bodyMass * data.xipos[body * 3];
      cy += bodyMass * data.xipos[body * 3 + 1];
      cz += bodyMass * data.xipos[body * 3 + 2];
    }
    const weight = mass * 9.81;
    stats.weight = weight;
    if (mass > 0) {
      cx /= mass; cy /= mass; cz /= mass;
      comHalo.position.set(cx, cy, cz);
      comMarker.position.set(cx, cy, cz);
      comLabel.sprite.position.set(cx, cy, cz + .035);
      comGround.position.set(cx, cy, .003);
      const positions = comStem.geometry.attributes.position;
      positions.setXYZ(0, cx, cy, cz);
      positions.setXYZ(1, cx, cy, .003);
      positions.needsUpdate = true;
      comStem.geometry.computeBoundingSphere();
      comStem.computeLineDistances();
      comHalo.visible = true;
      comMarker.visible = true;
      comStem.visible = true;
      comGround.visible = true;
      comLabel.sprite.visible = true;
    } else {
      comHalo.visible = false;
      comMarker.visible = false;
      comStem.visible = false;
      comGround.visible = false;
      comLabel.sprite.visible = false;
    }
    stats.comHeight = mass > 0 ? cz : 0;

    // 接触力：只要"机器人 ↔ 别的物体"的接触，两个都是机器人（或都是环境）的不画。
    let vertical = 0, maxForce = 0, involved = 0;
    contactSamples.length = 0;
    contactGroups.clear();
    const efc = data.efc_force;
    const cone = model.opt.cone;
    const vector = data.contact;
    try {
      const contacts = Math.min(Number(data.ncon) || 0, vector.size());
      for (let index = 0; index < contacts; index += 1) {
        const contact = vector.get(index);
        try {
          const robot1 = isRobotBody(model.geom_bodyid[contact.geom1]);
          const robot2 = isRobotBody(model.geom_bodyid[contact.geom2]);
          if (robot1 === robot2) continue;
          // 从约束力还原接触系下的 6D 力（mj_contactForce 在这个绑定里返回全零，见 contact-force.js）。
          contactForceInFrame(efc, contact.efc_address, contact.dim, cone, force);
          const frame = contact.frame;
          // frame 的三行是接触坐标系的三个轴（法线、切向 1、切向 2），法线从 geom1 指向 geom2。
          const sign = robot2 ? 1 : -1;
          const fx = sign * (force[0] * frame[0] + force[1] * frame[3] + force[2] * frame[6]);
          const fy = sign * (force[0] * frame[1] + force[1] * frame[4] + force[2] * frame[7]);
          const fz = sign * (force[0] * frame[2] + force[1] * frame[5] + force[2] * frame[8]);
          const magnitude = Math.hypot(fx, fy, fz);
          if (!(magnitude > 1e-3)) continue;
          involved += 1;
          vertical += fz;
          if (magnitude > maxForce) maxForce = magnitude;
          if (weight > 0) {
            const bodyId = model.geom_bodyid[robot2 ? contact.geom2 : contact.geom1];
            let sample = contactGroups.get(bodyId);
            if (!sample) {
              sample = { x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: 0, magnitude: 0, contactWeight: 0 };
              contactGroups.set(bodyId, sample);
            }
            // 同一刚性连杆的多个接触点合成一个合力；作用点按各接触力大小加权。
            sample.x += contact.pos[0] * magnitude;
            sample.y += contact.pos[1] * magnitude;
            sample.z += contact.pos[2] * magnitude;
            sample.fx += fx;
            sample.fy += fy;
            sample.fz += fz;
            sample.contactWeight += magnitude;
          }
        } finally {
          contact.delete?.();
        }
      }
    } finally {
      vector.delete?.();
    }
    // 小接触点很多时优先画真正承担载荷的箭头，避免先到的微弱接触挤掉主支撑力。
    for (const sample of contactGroups.values()) {
      sample.magnitude = Math.hypot(sample.fx, sample.fy, sample.fz);
      if (!(sample.magnitude > 1e-3) || !(sample.contactWeight > 0)) continue;
      sample.x /= sample.contactWeight;
      sample.y /= sample.contactWeight;
      sample.z /= sample.contactWeight;
      contactSamples.push(sample);
    }
    contactSamples.sort((a, b) => b.magnitude - a.magnitude);
    const drawn = Math.min(MAX_ARROWS, contactSamples.length);
    for (let index = 0; index < drawn; index += 1) {
      const sample = contactSamples[index];
      direction.set(sample.fx / sample.magnitude, sample.fy / sample.magnitude, sample.fz / sample.magnitude);
      origin.set(sample.x, sample.y, sample.z);
      const length = Math.min(MAX_LENGTH, Math.max(MIN_LENGTH, (sample.magnitude / weight) * LENGTH_PER_WEIGHT));
      placeArrow(arrows[index], contactRings[index], origin, direction, length, sample.magnitude, index < LABEL_ARROWS);
    }
    hideArrows(drawn);
    stats.vertical = vertical;
    stats.max = maxForce;
    stats.contacts = involved;
  }

  function setDark(next) {
    const value = Boolean(next);
    if (darkTheme === value) return;
    darkTheme = value;
    forceMaterial.color.setHex(value ? 0x8ee8f2 : FORCE_COLOR);
    contactMaterial.color.copy(forceMaterial.color);
    comMaterial.color.setHex(value ? 0xe8fdff : COM_COLOR);
    stemMaterial.color.copy(forceMaterial.color);
    for (const entry of arrows) entry.label.setDark(value);
    comLabel.setDark(value);
    // 本体轮廓也要适应新背景；关闭透镜时不触碰普通外观。
    if (enabled) { applyGhost(false); applyGhost(true); }
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    lastSample = 0;
    group.visible = enabled;
    if (!enabled) {
      hideArrows();
      comHalo.visible = false;
      comMarker.visible = false;
      comStem.visible = false;
      comGround.visible = false;
      comLabel.sprite.visible = false;
    }
    applyGhost(enabled);
    return enabled;
  }

  return {
    group,
    stats,
    update,
    setEnabled,
    setDark,
    isEnabled: () => enabled,
  };
}
