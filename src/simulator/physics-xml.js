// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    为 MuJoCo 生成"物理专用" MJCF：移除只用于渲染的 mesh geom 及其网格资产。
 *
 * 背景：
 *    页面用 Three.js 渲染，网格数据改从 meshes.bin（索引化二进制）读取；
 *    但同一份 MJCF 也交给 MuJoCo 编译。若不清除视觉 geom，MuJoCo 仍会去读原始
 *    STL，压缩网格就白做了。
 *    视觉 geom 的判据是 contype=0 且 conaffinity=0（自身属性或 class 默认值），
 *    这类 geom 不参与碰撞；配合 MJCF 中每个 body 都有显式 <inertial>，
 *    移除它们不改变质量、惯量与碰撞行为。
 */

/** 扫描 <default class="X"> 块（支持嵌套），返回 class → geom 默认属性。 */
function readDefaultClasses(xml) {
  const classes = new Map();
  let cursor = 0;
  while ((cursor = xml.indexOf("<default", cursor)) !== -1) {
    const tagEnd = xml.indexOf(">", cursor);
    if (tagEnd === -1) break;
    const tag = xml.slice(cursor, tagEnd + 1);
    const className = tag.match(/\bclass="([^"]+)"/)?.[1];
    const selfClosing = tag.endsWith("/>");
    if (className && !selfClosing) {
      // 找到配对的 </default>，只取该块内第一层的 <geom>。
      let depth = 1;
      let scan = tagEnd + 1;
      let blockEnd = -1;
      while (scan < xml.length) {
        const nextOpen = xml.indexOf("<default", scan);
        const nextClose = xml.indexOf("</default>", scan);
        if (nextClose === -1) break;
        if (nextOpen !== -1 && nextOpen < nextClose) { depth += 1; scan = nextOpen + 8; continue; }
        depth -= 1;
        if (depth === 0) { blockEnd = nextClose; break; }
        scan = nextClose + 10;
      }
      const block = blockEnd === -1 ? "" : xml.slice(tagEnd + 1, blockEnd);
      // 只保留第一层（去掉嵌套 default 的内容）里的 geom。
      const withoutNested = block.replace(/<default[\s\S]*?<\/default>/g, "");
      const geom = withoutNested.match(/<geom\b[^>]*\/?>/)?.[0];
      const attributes = {};
      if (geom) {
        const contype = geom.match(/\bcontype="([^"]+)"/)?.[1];
        const conaffinity = geom.match(/\bconaffinity="([^"]+)"/)?.[1];
        if (contype !== undefined) attributes.contype = contype;
        if (conaffinity !== undefined) attributes.conaffinity = conaffinity;
      }
      classes.set(className, attributes);
    }
    cursor = tagEnd + 1;
  }
  return classes;
}

const isZero = (value) => value !== undefined && Number(value) === 0;

/**
 * 判断一个 geom 是否只用于渲染。
 * @param {string} tag geom 标签原文
 * @param {Map<string, object>} classes class 默认值表
 */
function isVisualGeom(tag, classes) {
  const className = tag.match(/\bclass="([^"]+)"/)?.[1];
  const inherited = (className && classes.get(className)) || {};
  const contype = tag.match(/\bcontype="([^"]+)"/)?.[1] ?? inherited.contype;
  const conaffinity = tag.match(/\bconaffinity="([^"]+)"/)?.[1] ?? inherited.conaffinity;
  return isZero(contype) && isZero(conaffinity);
}

/**
 * 生成物理专用 MJCF。
 * @param {string} xml 完整 MJCF
 * @returns {{xml: string, removedGeoms: number, removedMeshAssets: string[], physicsMeshFiles: string[]}}
 */
export function stripVisualMeshes(xml) {
  const classes = readDefaultClasses(xml);
  const removedMeshAssets = [];
  const removedNames = new Set();
  let removedGeoms = 0;

  const withoutVisual = xml.replace(/<geom\b[^>]*?\/?>/g, (tag) => {
    if (!/\bmesh="/.test(tag)) return tag;
    if (!isVisualGeom(tag, classes)) return tag;
    removedGeoms += 1;
    const name = tag.match(/\bmesh="([^"]+)"/)?.[1];
    if (name) removedNames.add(name);
    return "";
  });

  // 只保留仍被 geom 引用的 <mesh> 资产；其余连同其文件一起从物理模型中移除。
  const physicsMeshFiles = [];
  const withoutUnusedAssets = withoutVisual.replace(/<mesh\b[^>]*?\/?>/g, (tag) => {
    const name = tag.match(/\bname="([^"]+)"/)?.[1];
    const file = tag.match(/\bfile="([^"]+)"/)?.[1];
    if (!name || !file) return tag;
    const stillUsed = new RegExp(`<geom\\b[^>]*\\bmesh="${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).test(withoutVisual);
    if (stillUsed) {
      physicsMeshFiles.push(file);
      return tag;
    }
    removedMeshAssets.push(name);
    return "";
  });

  return { xml: withoutUnusedAssets, removedGeoms, removedMeshAssets, physicsMeshFiles };
}
