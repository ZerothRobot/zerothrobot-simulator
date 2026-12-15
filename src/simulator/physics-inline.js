// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    把物理（碰撞）STL 网格改写成 MJCF 的内联 <mesh vertex="..." face="..."/> 属性。
 *
 * 背景：
 *    MjVFS.addBuffer 走 embind 的逐字节转换（convertJSArrayToNumberVector），
 *    实测 22 件 / 4.4 MB 碰撞网格要 ~1.7 s，占冷启动（~4 s）的四成以上；
 *    同一批三角形改成内联 XML 只要 ~0.64 s（Node 侧对照，.tmp/inline-xml-probe.mjs）。
 *    顶点按"首次出现顺序"去重，与 MuJoCo 自己读 STL 后的顶点表同序；
 *    数字按 9 位有效数字输出（float32 读回逐位相同），因此物理量不变。
 *
 *    渲染网格（meshes.bin）与折痕法线都不经过这里，只有碰撞网格改写。
 */

/** 解析二进制 STL：返回未去重的三角形顶点（每三角形 9 个 float32）与三角形数。 */
export function parseBinaryStl(bytes) {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  const triangles = view.getUint32(80, true);
  const positions = new Float32Array(triangles * 9);
  let cursor = 84;
  for (let index = 0; index < triangles; index += 1) {
    const base = index * 9;
    for (let corner = 0; corner < 3; corner += 1) {
      const at = cursor + 12 + corner * 12;
      positions[base + corner * 3] = view.getFloat32(at, true);
      positions[base + corner * 3 + 1] = view.getFloat32(at + 4, true);
      positions[base + corner * 3 + 2] = view.getFloat32(at + 8, true);
    }
    cursor += 50;
  }
  return { positions, triangles };
}

/**
 * 按首次出现顺序去重顶点（比较 float32 位模式，-0 与 0 视为不同，与 MuJoCo 一致）。
 * @returns {{unique: Float32Array, faces: Uint32Array, uniqueCount: number}}
 */
export function dedupeVertices(positions, triangles) {
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  const uniqueBits = new Uint32Array(positions.length);
  const faces = new Uint32Array(triangles * 3);
  // 开放寻址哈希：负载因子 ≤ 0.5，探测线性前移。
  let capacity = 16;
  while (capacity < triangles * 6) capacity *= 2;
  const table = new Int32Array(capacity).fill(-1);
  const mask = capacity - 1;
  let uniqueCount = 0;
  for (let index = 0; index < triangles * 3; index += 1) {
    const x = bits[index * 3];
    const y = bits[index * 3 + 1];
    const z = bits[index * 3 + 2];
    let slot = ((Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0) & mask;
    for (;;) {
      const candidate = table[slot];
      if (candidate < 0) {
        table[slot] = uniqueCount;
        uniqueBits[uniqueCount * 3] = x;
        uniqueBits[uniqueCount * 3 + 1] = y;
        uniqueBits[uniqueCount * 3 + 2] = z;
        faces[index] = uniqueCount;
        uniqueCount += 1;
        break;
      }
      const at = candidate * 3;
      if (uniqueBits[at] === x && uniqueBits[at + 1] === y && uniqueBits[at + 2] === z) {
        faces[index] = candidate;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }
  return { unique: new Float32Array(uniqueBits.buffer, 0, uniqueCount * 3), faces, uniqueCount };
}

// 9 位有效数字保证 float32 读回逐位相同；再取最短表示，尾随 0 全部省掉（0.5 而不是 0.500000000）。
const formatFloat = (value) => String(Number(value.toPrecision(9)));

/** 一件二进制 STL → MJCF <mesh> 的 vertex / face 属性文本。 */
export function meshInlineAttributes(bytes) {
  const { positions, triangles } = parseBinaryStl(bytes);
  const { unique, faces, uniqueCount } = dedupeVertices(positions, triangles);
  const vertex = new Array(uniqueCount * 3);
  for (let index = 0; index < vertex.length; index += 1) vertex[index] = formatFloat(unique[index]);
  return { vertex: vertex.join(" "), face: faces.join(" "), triangles, uniqueCount };
}

/**
 * 把物理 MJCF 里仍带 file="…" 的 <mesh> 换成内联顶点 / 面。
 * 引用了但没给字节的保持原样（交给 MuJoCo 报错，不在这里吞掉）。
 * @param {string} xml 物理专用 MJCF
 * @param {{file: string, bytes: Uint8Array|ArrayBuffer}[]} meshes 物理网格
 * @returns {{xml: string, inlined: number}}
 */
export function inlinePhysicsMeshes(xml, meshes) {
  const byFile = new Map(meshes.map(({ file, bytes }) => [file, bytes]));
  let inlined = 0;
  const rewritten = xml.replace(/<mesh\b[^>]*?\/?>/g, (tag) => {
    const file = tag.match(/\bfile="([^"]+)"/)?.[1];
    const bytes = file ? byFile.get(file) : undefined;
    if (!bytes) return tag;
    const { vertex, face } = meshInlineAttributes(bytes);
    const selfClosing = tag.endsWith("/>");
    const head = tag
      .slice(0, selfClosing ? -2 : -1)
      .replace(/\s*\bfile="[^"]*"/, "")
      .replace(/\s*\bcontent_type="[^"]*"/, "");
    inlined += 1;
    return `${head} vertex="${vertex}" face="${face}"${selfClosing ? "/>" : ">"}`;
  });
  return { xml: rewritten, inlined };
}
