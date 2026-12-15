// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    读取 SuperMimic 轨迹样例并构造策略观测历史与未来动作目标。
 *    特征布局与 origo-supermimic 的 MotionLib、MDP 和 Policy 保持一致。
 */

import * as THREE from "three";
import { tr } from "./i18n.js";

export const SUPER_MIMIC_FRAME_SIZE = 55;
export const SUPER_MIMIC_OBSERVATION_SIZE = 75;
export const SUPER_MIMIC_GOAL_FRAME_SIZE = 57;

const toQuaternion = (wxyz) => new THREE.Quaternion(wxyz[1], wxyz[2], wxyz[3], wxyz[0]);
const rotationArray = (quaternion) => {
  const matrix = new THREE.Matrix4().makeRotationFromQuaternion(quaternion).elements;
  return [matrix[0], matrix[4], matrix[8], matrix[1], matrix[5], matrix[9], matrix[2], matrix[6], matrix[10]];
};
const rotateInverse = (vector, quaternion) => new THREE.Vector3(...vector).applyQuaternion(quaternion.clone().invert()).toArray();

export function parseMotionCatalog(source) {
  const catalog = typeof source === "string" ? JSON.parse(source) : source;
  if (catalog?.version !== 1 || catalog.robot !== "origo" || catalog.fps !== 50 || catalog.frameSize !== SUPER_MIMIC_FRAME_SIZE || !Array.isArray(catalog.clips) || !catalog.clips.length) {
    throw new Error(tr("SuperMimic 动作资产版本或机器人配置无效"));
  }
  const ids = new Set();
  const clips = catalog.clips.map((clip) => {
    if (!clip.id || !clip.title || ids.has(clip.id) || !Number.isInteger(clip.frames) || clip.frames < 2 || !Array.isArray(clip.data) || clip.data.length !== clip.frames * SUPER_MIMIC_FRAME_SIZE || !clip.data.every(Number.isFinite)) {
      throw new Error(tr("SuperMimic 动作片段无效：{0}", clip.id || "unknown"));
    }
    ids.add(clip.id);
    return { ...clip, data: Float32Array.from(clip.data) };
  });
  return { ...catalog, clips };
}

export function motionFrame(clip, index) {
  const frame = Math.max(0, Math.min(clip.frames - 1, index));
  const offset = frame * SUPER_MIMIC_FRAME_SIZE;
  return clip.data.subarray(offset, offset + SUPER_MIMIC_FRAME_SIZE);
}

export function buildSuperMimicObservation({ jointPosition, jointVelocity, defaultPose, rootQuaternion, rootAngularVelocity, previousAction, referenceQuaternion }) {
  const root = toQuaternion(rootQuaternion);
  const reference = toQuaternion(referenceQuaternion);
  const gravity = rotateInverse([0, 0, -1], root);
  const localAngularVelocity = rotateInverse(rootAngularVelocity, root);
  const relativeRotation = rotationArray(root.clone().invert().multiply(reference));
  return Float32Array.from([
    ...jointPosition.map((value, index) => value - defaultPose[index]),
    ...jointVelocity,
    ...localAngularVelocity,
    ...gravity,
    ...previousAction,
    relativeRotation[0], relativeRotation[1], relativeRotation[3], relativeRotation[4], relativeRotation[6], relativeRotation[7],
  ]);
}

function yawProjection(rootQuaternion) {
  const rotation = rotationArray(toQuaternion(rootQuaternion));
  const norm = Math.hypot(rotation[0], rotation[3]);
  const cosine = norm > 1e-6 ? rotation[0] / norm : 1;
  const sine = norm > 1e-6 ? rotation[3] / norm : 0;
  return { cosine, sine };
}

function rootLocal(vector, rotation) {
  return [
    rotation[0] * vector[0] + rotation[3] * vector[1] + rotation[6] * vector[2],
    rotation[1] * vector[0] + rotation[4] * vector[1] + rotation[7] * vector[2],
    rotation[2] * vector[0] + rotation[5] * vector[1] + rotation[8] * vector[2],
  ];
}

export function buildSuperMimicGoal(clip, frameIndex, goalFrames = 10, holdFinal = false) {
  const current = motionFrame(clip, frameIndex);
  const currentQuaternion = current.subarray(3, 7);
  const { cosine, sine } = yawProjection(currentQuaternion);
  const goal = new Float32Array(goalFrames * SUPER_MIMIC_GOAL_FRAME_SIZE);
  for (let horizon = 1; horizon <= goalFrames; horizon += 1) {
    const requestedFrame = frameIndex + horizon;
    const referenceRecorded = holdFinal || requestedFrame < clip.frames;
    const future = motionFrame(clip, requestedFrame);
    const offset = (horizon - 1) * SUPER_MIMIC_GOAL_FRAME_SIZE;
    const dx = future[0] - current[0], dy = future[1] - current[1], dz = future[2] - current[2];
    goal[offset] = cosine * dx + sine * dy;
    goal[offset + 1] = -sine * dx + cosine * dy;
    goal[offset + 2] = dz;

    const futureRotation = rotationArray(toQuaternion(future.subarray(3, 7)));
    const relative = [
      cosine * futureRotation[0] + sine * futureRotation[3], cosine * futureRotation[1] + sine * futureRotation[4], cosine * futureRotation[2] + sine * futureRotation[5],
      -sine * futureRotation[0] + cosine * futureRotation[3], -sine * futureRotation[1] + cosine * futureRotation[4], -sine * futureRotation[2] + cosine * futureRotation[5],
      futureRotation[6], futureRotation[7], futureRotation[8],
    ];
    goal.set([relative[0], relative[1], relative[3], relative[4], relative[6], relative[7]], offset + 3);
    goal.set(referenceRecorded ? rootLocal(future.subarray(7, 10), futureRotation) : [0, 0, 0], offset + 9);
    goal.set(referenceRecorded ? rootLocal(future.subarray(10, 13), futureRotation) : [0, 0, 0], offset + 12);
    goal.set(future.subarray(13, 34), offset + 15);
    for (let joint = 0; joint < 21; joint += 1) goal[offset + 36 + joint] = referenceRecorded ? future[34 + joint] * 0.1 : 0;
  }
  return goal;
}
