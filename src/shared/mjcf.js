// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    提供 MJCF 解析和 Three.js 变换所需的共用工具。
 *    首页查看器与 Simulator 使用同一套属性读取和坐标变换规则。
 */

export const assetUrl = (path) => `${import.meta.env.BASE_URL}${path.replace(/^\/+/, "")}`;

export const attribute = (element, name, fallback = "") => element.getAttribute(name) ?? fallback;

export function vector(text, size, fallback) {
  const values = (text || "").trim().split(/\s+/).map(Number);
  return values.length === size && values.every(Number.isFinite) ? values : fallback;
}

export function applyTransform(node, element) {
  const position = vector(attribute(element, "pos"), 3, [0, 0, 0]);
  const quaternion = vector(attribute(element, "quat"), 4, [1, 0, 0, 0]);
  node.position.fromArray(position);
  node.quaternion.set(quaternion[1], quaternion[2], quaternion[3], quaternion[0]);
}

export function parseMujocoXml(source) {
  const document = new DOMParser().parseFromString(source, "text/xml");
  if (document.querySelector("parsererror") || document.documentElement.tagName !== "mujoco") {
    throw new Error("机器人场景 XML 无效");
  }
  return document;
}
