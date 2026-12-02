// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    构建期使用的网格打包纯函数（STL 解析、顶点去重、二进制序列化）。
 *    与 src/simulator/mesh-pack.js 的读取端配对；这里只跑在 Node 侧。
 */

import { MESH_PACK_MAGIC, MESH_PACK_VERSION } from "../src/simulator/mesh-pack.js";

const STL_HEADER = 84;
const STL_TRIANGLE = 50;

/** 解析二进制 STL，返回三角形顶点（每个三角形 3 个 xyz）。 */
export function readStl(bytes) {
  if (bytes.length < STL_HEADER) throw new Error("STL 过短");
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
 * 序列化为 meshes.bin（每段顶点数据前补零到 4 字节对齐）。
 * @param {{name: string, vertices: Float32Array, indices: Uint16Array|Uint32Array}[]} meshes
 */
export function packMeshes(meshes) {
  const encoder = new TextEncoder();
  const names = meshes.map((mesh) => encoder.encode(mesh.name));
  const padTo4 = (value) => (4 - (value % 4)) % 4;

  let size = 8;
  for (let index = 0; index < meshes.length; index += 1) {
    const header = 1 + names[index].length + 4 + 4 + 1;
    size += header + padTo4(size + header) + meshes[index].vertices.byteLength + meshes[index].indices.byteLength;
  }

  const buffer = new ArrayBuffer(size);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let offset = 0;
  for (const byte of encoder.encode(MESH_PACK_MAGIC)) bytes[offset++] = byte;
  view.setUint16(offset, MESH_PACK_VERSION, true); offset += 2;
  view.setUint16(offset, meshes.length, true); offset += 2;
  for (let index = 0; index < meshes.length; index += 1) {
    const mesh = meshes[index];
    const nameBytes = names[index];
    bytes[offset++] = nameBytes.length;
    bytes.set(nameBytes, offset); offset += nameBytes.length;
    view.setUint32(offset, mesh.vertices.length / 3, true); offset += 4;
    view.setUint32(offset, mesh.indices.length, true); offset += 4;
    bytes[offset++] = mesh.indices.BYTES_PER_ELEMENT;
    while (offset % 4 !== 0) bytes[offset++] = 0;
    bytes.set(new Uint8Array(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength), offset);
    offset += mesh.vertices.byteLength;
    bytes.set(new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength), offset);
    offset += mesh.indices.byteLength;
  }
  if (offset !== size) throw new Error(`打包长度不符：${offset} != ${size}`);
  return bytes;
}
