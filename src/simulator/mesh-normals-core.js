// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    折痕法线的纯计算：不依赖 three，worker 与主线程共用同一份实现。
 *
 * 背景：
 *    meshes.bin 不含法线，渲染端原先用 flatShading 从屏幕空间导数重算面法线，
 *    机器人因此整体呈"折面低模"质感。这里在加载时算一次，替代 flatShading。
 *    最大那台机器人实测 1.7 s：挪进 worker 后与碰撞网格下载、MuJoCo 编译并行，
 *    主线程不再被它卡住（worker 不可用时由 mesh-normals.js 回退同步计算）。
 *
 * 复杂度：每个角点遍历该顶点的相邻面，总量约等于 Σ(顶点价²)，
 *    按单件网格处理，峰值内存只与最大单件相关。
 */

const DEGENERATE = 1e-12;

/** 默认折痕角 38°（弧度）：相邻面夹角小于它就平滑，大于它保留硬边。 */
export const DEFAULT_CREASE_ANGLE = (38 * Math.PI) / 180;

/**
 * @param {Float32Array} positions 顶点坐标（xyz 连续）
 * @param {Uint16Array|Uint32Array} indexArray 三角形索引
 * @param {number} creaseAngle 折痕角（弧度）
 * @returns {{positions: Float32Array, normals: Int16Array, index: Uint16Array|Uint32Array, vertexCount: number}|null}
 *   positions 按新顶点编号重排（只含被引用的顶点）；normals 是归一化 Int16；
 *   缺少索引或位置时返回 null（调用方原样返回源几何）。
 */
export function creasedNormals(positions, indexArray, creaseAngle = DEFAULT_CREASE_ANGLE) {
  if (!positions || !indexArray || indexArray.length === 0) return null;
  const triangleCount = Math.floor(indexArray.length / 3);
  const vertexCount = Math.floor(positions.length / 3);
  const cosCrease = Math.cos(creaseAngle);

  // 面法线（未归一化：叉积长度即两倍面积，直接当面积权重用）。
  const faceNormals = new Float32Array(triangleCount * 3);
  const faceLengths = new Float32Array(triangleCount);
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const a = indexArray[triangle * 3] * 3;
    const b = indexArray[triangle * 3 + 1] * 3;
    const c = indexArray[triangle * 3 + 2] * 3;
    const e1x = positions[b] - positions[a], e1y = positions[b + 1] - positions[a + 1], e1z = positions[b + 2] - positions[a + 2];
    const e2x = positions[c] - positions[a], e2y = positions[c + 1] - positions[a + 1], e2z = positions[c + 2] - positions[a + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    faceNormals[triangle * 3] = nx;
    faceNormals[triangle * 3 + 1] = ny;
    faceNormals[triangle * 3 + 2] = nz;
    faceLengths[triangle] = Math.hypot(nx, ny, nz);
  }

  // 顶点 → 相邻面（CSR 压缩行）。
  const start = new Uint32Array(vertexCount + 1);
  for (let i = 0; i < indexArray.length; i += 1) start[indexArray[i] + 1] += 1;
  for (let vertex = 0; vertex < vertexCount; vertex += 1) start[vertex + 1] += start[vertex];
  const cursor = start.slice(0, vertexCount);
  const adjacency = new Uint32Array(indexArray.length);
  for (let i = 0; i < indexArray.length; i += 1) {
    const vertex = indexArray[i];
    adjacency[cursor[vertex]++] = Math.floor(i / 3);
  }

  // 每个角点一条法线；同一顶点上量化后相同的法线合并成一个新顶点。
  // 新顶点的位置必须跟着法线一起重排：索引改指向新编号后，位置数组若仍是旧顺序，
  // 网格会被整体打乱（三角形引用到别的顶点的坐标）。
  const remap = new Map();
  const newIndex = new Uint32Array(indexArray.length);
  let origins = new Uint32Array(Math.max(1024, vertexCount));
  let capacity = Math.max(1024, vertexCount) * 3;
  let normals = new Float32Array(capacity);
  let normalCount = 0;

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const fx = faceNormals[triangle * 3], fy = faceNormals[triangle * 3 + 1], fz = faceNormals[triangle * 3 + 2];
    const flen = faceLengths[triangle];
    for (let corner = 0; corner < 3; corner += 1) {
      const i = triangle * 3 + corner;
      const vertex = indexArray[i];
      let sx = 0, sy = 0, sz = 0;
      if (flen > DEGENERATE) {
        for (let k = start[vertex]; k < start[vertex + 1]; k += 1) {
          const other = adjacency[k];
          const olen = faceLengths[other];
          if (olen <= DEGENERATE) continue;
          const ox = faceNormals[other * 3], oy = faceNormals[other * 3 + 1], oz = faceNormals[other * 3 + 2];
          if ((fx * ox + fy * oy + fz * oz) / (flen * olen) >= cosCrease) { sx += ox; sy += oy; sz += oz; }
        }
      }
      const slen = Math.hypot(sx, sy, sz);
      let nx = 0, ny = 0, nz = 1;
      if (slen > DEGENERATE) { nx = sx / slen; ny = sy / slen; nz = sz / slen; }
      // 量化到 8 位做去重键：顶点索引 × 256³ 远小于 2^53，用数值键避免字符串开销。
      const key = (((vertex * 256 + Math.round((nx * .5 + .5) * 255)) * 256 + Math.round((ny * .5 + .5) * 255)) * 256)
        + Math.round((nz * .5 + .5) * 255);
      let id = remap.get(key);
      if (id === undefined) {
        id = normalCount;
        normalCount += 1;
        if (normalCount * 3 > capacity) {
          capacity *= 2;
          const grown = new Float32Array(capacity);
          grown.set(normals);
          normals = grown;
          const grownOrigins = new Uint32Array(capacity / 3);
          grownOrigins.set(origins);
          origins = grownOrigins;
        }
        normals[id * 3] = nx; normals[id * 3 + 1] = ny; normals[id * 3 + 2] = nz;
        origins[id] = vertex;
        remap.set(key, id);
      }
      newIndex[i] = id;
    }
  }

  // 按新顶点编号重排位置（只拷贝被引用到的顶点）。
  const newPositions = new Float32Array(normalCount * 3);
  for (let id = 0; id < normalCount; id += 1) {
    const source = origins[id] * 3;
    newPositions[id * 3] = positions[source];
    newPositions[id * 3 + 1] = positions[source + 1];
    newPositions[id * 3 + 2] = positions[source + 2];
  }

  // 法线量化成 Int16 归一化（3×2 字节）而不是 Float32（3×4 字节）：
  // 最大那台机器人有 210 万顶点，这一条就省下约 12 MB 显存/内存，着色精度仍是 1/32767。
  const packed = new Int16Array(normalCount * 3);
  for (let i = 0; i < normalCount * 3; i += 1) {
    packed[i] = Math.round(Math.max(-1, Math.min(1, normals[i])) * 32767);
  }

  return {
    positions: newPositions,
    normals: packed,
    index: normalCount > 65535 ? newIndex : new Uint16Array(newIndex),
    vertexCount: normalCount,
  };
}
