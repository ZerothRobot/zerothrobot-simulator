// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    读取 scripts/pack-meshes.mjs 生成的索引化网格包。
 *    顶点坐标是原始 float32（无损），索引按顶点数选择 uint16 / uint32；不含法线，
 *    渲染端用 flatShading 从屏幕空间导数重算，与 STL 的逐面法线外观一致。
 */

export const MESH_PACK_MAGIC = "OMSH";
export const MESH_PACK_VERSION = 1;

/**
 * 解析网格包。
 * @param {Uint8Array|ArrayBuffer} source meshes.bin 的内容（两种都接受，fetchBinary 返回 ArrayBuffer）
 * @returns {Map<string, {positions: Float32Array, indices: Uint16Array|Uint32Array, triangles: number}>}
 */
export function parseMeshPack(source) {
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
  if (bytes.length < 8) throw new Error("网格包过短");
  const text = new TextDecoder();
  const magic = text.decode(bytes.subarray(0, 4));
  if (magic !== MESH_PACK_MAGIC) throw new Error(`网格包标识不符：${JSON.stringify(magic)}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version !== MESH_PACK_VERSION) throw new Error(`不支持的网格包版本：${version}`);
  const count = view.getUint16(6, true);
  const meshes = new Map();
  let offset = 8;
  for (let index = 0; index < count; index += 1) {
    const nameLength = view.getUint8(offset); offset += 1;
    const name = text.decode(bytes.subarray(offset, offset + nameLength)); offset += nameLength;
    const vertexCount = view.getUint32(offset, true); offset += 4;
    const indexCount = view.getUint32(offset, true); offset += 4;
    const indexBytes = view.getUint8(offset); offset += 1;
    if (indexBytes !== 2 && indexBytes !== 4) throw new Error(`网格 ${name} 的索引宽度非法：${indexBytes}`);
    while (offset % 4 !== 0) offset += 1;
    const positions = new Float32Array(vertexCount * 3);
    new Uint8Array(positions.buffer).set(bytes.subarray(offset, offset + positions.byteLength));
    offset += positions.byteLength;
    const indices = indexBytes === 2 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
    new Uint8Array(indices.buffer).set(bytes.subarray(offset, offset + indices.byteLength));
    offset += indices.byteLength;
    if (indexCount % 3 !== 0) throw new Error(`网格 ${name} 的索引数不是 3 的倍数`);
    meshes.set(name, { positions, indices, triangles: indexCount / 3 });
  }
  if (offset !== bytes.length) throw new Error(`网格包尾部有多余数据：${offset} != ${bytes.length}`);
  return meshes;
}
