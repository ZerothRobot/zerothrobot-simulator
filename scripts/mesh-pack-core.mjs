// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    构建期使用的网格打包纯函数（STL 解析、顶点去重、二进制序列化）。
 *    与 src/simulator/mesh-pack.js 的读取端配对；这里只跑在 Node 侧。
 */

import { MeshoptEncoder } from "meshoptimizer/encoder";

import { MESH_PACK_MAGIC, MESH_PACK_VERSION } from "../src/simulator/mesh-pack.js";

const STL_HEADER = 84;
const STL_TRIANGLE = 50;
const QUANT_LEVELS = 65535;
const QUANT_OFFSET = 32768;

/** 解析二进制 STL，返回三角形顶点（每个三角形 3 个 xyz）。 */
export function readStl(bytes) {
  if (bytes.length < STL_HEADER) throw new Error("STL 过短");
  // Git LFS 指针只有 ~130 字节，若不先拉取会被当作 STL 解析并报"长度不符"。
    if (bytes.length < 512) {
      const head = Buffer.from(bytes.subarray(0, 64)).toString("utf8");
      if (head.startsWith("version https://git-lfs")) {
        throw new Error("STL 是 Git LFS 指针而非真实文件，请先执行 git lfs pull（CI 需 checkout 时拉取 LFS）");
      }
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  if (bytes.length !== STL_HEADER + STL_TRIANGLE * count) {
    throw new Error(`STL 长度与三角形数不符：${bytes.length} != ${STL_HEADER + STL_TRIANGLE * count}`);
  }
  const positions = new Float32Array(count * 9);
  for (let triangle = 0; triangle < count; triangle += 1) {
    const start = STL_HEADER + triangle * STL_TRIANGLE + 12;
    for (let corner = 0; corner < 9; corner += 1) positions[triangle * 9 + corner] = view.getFloat32(start + corner * 4, true);
  }
  return { count, positions };
}

/**
 * 顶点去重：按 float32 位模式完全一致才合并，保证几何逐位无损。
 * @returns {{vertices: Float32Array, indices: Uint32Array, unique: number}}
 */
export function indexMesh(positions, triangleCount) {
  const vertices = [];
  const lookup = new Map();
  const indices = new Uint32Array(triangleCount * 3);
  const key = new Float32Array(3);
  const keyBytes = new Uint8Array(key.buffer);
  for (let corner = 0; corner < triangleCount * 3; corner += 1) {
    key[0] = positions[corner * 3];
    key[1] = positions[corner * 3 + 1];
    key[2] = positions[corner * 3 + 2];
    let id = "";
    for (let byte = 0; byte < 12; byte += 1) id += `${keyBytes[byte]},`;
    let index = lookup.get(id);
    if (index === undefined) {
      index = vertices.length / 3;
      lookup.set(id, index);
      vertices.push(key[0], key[1], key[2]);
    }
    indices[corner] = index;
  }
  return { vertices: Float32Array.from(vertices), indices, unique: vertices.length / 3 };
}

/**
 * 序列化为 meshes.bin（OMSH v2）。顶点量化为 int16（每轴 min/span）后经 meshopt 顶点编码，
 * 索引经 meshopt 索引序列编码（逐位无损）；每段编码数据前补零到 4 字节对齐。
 * @param {{name: string, vertices: Float32Array, indices: Uint16Array|Uint32Array}[]} meshes
 */
export async function packMeshes(meshes) {
  await MeshoptEncoder.ready;
  const encoder = new TextEncoder();
  const padTo4 = (value) => (4 - (value % 4)) % 4;

  const entries = meshes.map((mesh) => {
    const vertexCount = mesh.vertices.length / 3;
    const indexCount = mesh.indices.length;
    const indexBytes = mesh.indices.BYTES_PER_ELEMENT;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = mesh.vertices[vertex * 3 + axis];
        if (value < min[axis]) min[axis] = value;
        if (value > max[axis]) max[axis] = value;
      }
    }
    const span = [0, 1, 2].map((axis) => (max[axis] - min[axis]) || 1);
    const quantized = new Int16Array(vertexCount * 4);
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const normalized = (mesh.vertices[vertex * 3 + axis] - min[axis]) / span[axis];
        quantized[vertex * 4 + axis] = Math.max(-QUANT_OFFSET, Math.min(QUANT_LEVELS - QUANT_OFFSET, Math.round(normalized * QUANT_LEVELS - QUANT_OFFSET)));
      }
    }
    const encodedVertices = MeshoptEncoder.encodeVertexBuffer(new Uint8Array(quantized.buffer), vertexCount, 8);
    const encodedIndices = MeshoptEncoder.encodeIndexSequence(new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength), indexCount, indexBytes);
    return { name: encoder.encode(mesh.name), vertexCount, indexCount, indexBytes, min, span, encodedVertices, encodedIndices };
  });

  let size = 8;
  for (const entry of entries) {
    const header = 1 + entry.name.length + 4 + 4 + 1 + 12 + 12 + 4 + 4;
    size += header + padTo4(size + header) + entry.encodedVertices.length + entry.encodedIndices.length;
  }

  const buffer = new ArrayBuffer(size);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let offset = 0;
  for (const byte of encoder.encode(MESH_PACK_MAGIC)) bytes[offset++] = byte;
  view.setUint16(offset, MESH_PACK_VERSION, true); offset += 2;
  view.setUint16(offset, entries.length, true); offset += 2;
  for (const entry of entries) {
    bytes[offset++] = entry.name.length;
    bytes.set(entry.name, offset); offset += entry.name.length;
    view.setUint32(offset, entry.vertexCount, true); offset += 4;
    view.setUint32(offset, entry.indexCount, true); offset += 4;
    bytes[offset++] = entry.indexBytes;
    for (let axis = 0; axis < 3; axis += 1) { view.setFloat32(offset, entry.min[axis], true); offset += 4; }
    for (let axis = 0; axis < 3; axis += 1) { view.setFloat32(offset, entry.span[axis], true); offset += 4; }
    view.setUint32(offset, entry.encodedVertices.length, true); offset += 4;
    view.setUint32(offset, entry.encodedIndices.length, true); offset += 4;
    while (offset % 4 !== 0) bytes[offset++] = 0;
    bytes.set(entry.encodedVertices, offset); offset += entry.encodedVertices.length;
    bytes.set(entry.encodedIndices, offset); offset += entry.encodedIndices.length;
  }
  if (offset !== size) throw new Error(`打包长度不符：${offset} != ${size}`);
  return bytes;
}
