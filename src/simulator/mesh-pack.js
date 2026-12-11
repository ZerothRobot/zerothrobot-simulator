// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    读取 scripts/pack-meshes.mjs 生成的索引化网格包（OMSH v2）。
 *    顶点经 int16 量化后用 meshopt 顶点编码压缩，索引经 meshopt 索引序列编码（逐位无损）；
 *    每网格携带量化 min/span 供反量化。不含法线，渲染端用 flatShading 从屏幕空间导数重算。
 *    量化最大误差约 span/131070（机器人网格实测 ≤0.003 mm），仅影响渲染、不参与物理。
 */

import { MeshoptDecoder } from "meshoptimizer/decoder";
import { tr } from "./i18n.js";

export const MESH_PACK_MAGIC = "OMSH";
export const MESH_PACK_VERSION = 2;

const QUANT_LEVELS = 65535;
const QUANT_OFFSET = 32768;

/**
 * 解析网格包。
 * @param {Uint8Array|ArrayBuffer} source meshes.bin 的内容（两种都接受，fetchBinary 返回 ArrayBuffer）
 * @returns {Promise<Map<string, {positions: Float32Array, indices: Uint16Array|Uint32Array, triangles: number}>>}
 */
export async function parseMeshPack(source) {
  await MeshoptDecoder.ready;
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
  if (bytes.length < 8) throw new Error(tr("网格包过短"));
  const text = new TextDecoder();
  const magic = text.decode(bytes.subarray(0, 4));
  if (magic !== MESH_PACK_MAGIC) throw new Error(tr("网格包标识不符：{0}", JSON.stringify(magic)));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version !== MESH_PACK_VERSION) throw new Error(tr("不支持的网格包版本：{0}", version));
  const count = view.getUint16(6, true);
  const meshes = new Map();
  let offset = 8;
  for (let index = 0; index < count; index += 1) {
    const nameLength = view.getUint8(offset); offset += 1;
    const name = text.decode(bytes.subarray(offset, offset + nameLength)); offset += nameLength;
    const vertexCount = view.getUint32(offset, true); offset += 4;
    const indexCount = view.getUint32(offset, true); offset += 4;
    const indexBytes = view.getUint8(offset); offset += 1;
    if (indexBytes !== 2 && indexBytes !== 4) throw new Error(tr("网格 {0} 的索引宽度非法：{1}", name, indexBytes));
    const min = [view.getFloat32(offset, true), view.getFloat32(offset + 4, true), view.getFloat32(offset + 8, true)]; offset += 12;
    const span = [view.getFloat32(offset, true), view.getFloat32(offset + 4, true), view.getFloat32(offset + 8, true)]; offset += 12;
    const vertexBytes = view.getUint32(offset, true); offset += 4;
    const indexBytesEncoded = view.getUint32(offset, true); offset += 4;
    while (offset % 4 !== 0) offset += 1;

    const encodedVertices = bytes.subarray(offset, offset + vertexBytes); offset += vertexBytes;
    const encodedIndices = bytes.subarray(offset, offset + indexBytesEncoded); offset += indexBytesEncoded;

    const quantized = new Int16Array(vertexCount * 4);
    MeshoptDecoder.decodeVertexBuffer(new Uint8Array(quantized.buffer), vertexCount, 8, encodedVertices);
    const positions = new Float32Array(vertexCount * 3);
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        positions[vertex * 3 + axis] = ((quantized[vertex * 4 + axis] + QUANT_OFFSET) / QUANT_LEVELS) * span[axis] + min[axis];
      }
    }
    const indices = indexBytes === 2 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
    MeshoptDecoder.decodeIndexSequence(new Uint8Array(indices.buffer), indexCount, indexBytes, encodedIndices);
    if (indexCount % 3 !== 0) throw new Error(tr("网格 {0} 的索引数不是 3 的倍数", name));
    meshes.set(name, { positions, indices, triangles: indexCount / 3 });
  }
  if (offset !== bytes.length) throw new Error(tr("网格包尾部有多余数据：{0} != {1}", offset, bytes.length));
  return meshes;
}