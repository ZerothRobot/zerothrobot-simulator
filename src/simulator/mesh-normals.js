// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    给索引化网格补"折痕法线"：同一顶点上夹角小于阈值的相邻面共享一条平滑法线，
 *    超过阈值的硬边保持锐利。输出仍是索引化几何，只在硬边处拆分顶点。
 *
 * 背景：
 *    meshes.bin 不含法线，渲染端原先用 flatShading 从屏幕空间导数重算面法线，
 *    机器人因此整体呈"折面低模"质感。这里在加载时算一次，替代 flatShading。
 *
 *    计算本体在 mesh-normals-core.js（无 three 依赖）：robot-assets.js 会在网格包解码后
 *    把它交给 worker 预先算好，这里只负责把结果包成 three 几何；worker 不可用时
 *    withCreasedNormals 直接在主线程同步算（行为完全一致）。
 */

import * as THREE from "three";

import { DEFAULT_CREASE_ANGLE, creasedNormals } from "./mesh-normals-core.js";

/**
 * 把 creasedNormals 的纯数组结果包成 three 几何（worker 与主线程共用同一出口）。
 * @param {{positions: Float32Array, normals: Int16Array, index: Uint16Array|Uint32Array}} baked
 * @returns {THREE.BufferGeometry}
 */
export function geometryFromCreased(baked) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(baked.positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(baked.normals, 3, true));
  geometry.setIndex(new THREE.BufferAttribute(baked.index, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * @param {THREE.BufferGeometry} source 索引化几何（只需 position + index）
 * @param {number} creaseAngle 折痕角（弧度）：相邻面夹角小于它就平滑，大于它保留硬边
 * @returns {THREE.BufferGeometry} 带 normal 的新几何；位置按新顶点编号重排（只含被引用的顶点）
 */
export function withCreasedNormals(source, creaseAngle = DEFAULT_CREASE_ANGLE) {
  const position = source.getAttribute("position");
  const index = source.getIndex();
  if (!index || !position) return source;
  const baked = creasedNormals(position.array, index.array, creaseAngle);
  if (!baked) return source;
  return geometryFromCreased(baked);
}
