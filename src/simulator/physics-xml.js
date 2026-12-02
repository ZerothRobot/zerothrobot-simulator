// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    为 MuJoCo 生成"物理专用" MJCF：移除只用于渲染的 mesh geom 及其网格资产，
 *    以及把地形编辑结果写入场景 XML。
 *
 * 背景：
 *    页面用 Three.js 渲染，网格数据改从 meshes.bin（索引化二进制）读取；
 *    但同一份 MJCF 也交给 MuJoCo 编译。若不清除视觉 geom，MuJoCo 仍会去读原始
 *    STL，压缩网格就白做了。
 *    视觉 geom 的判据是 contype=0 且 conaffinity=0（自身属性或 class 默认值），
 *    这类 geom 不参与碰撞；配合 MJCF 中每个 body 都有显式 <inertial>，
 *    移除它们不改变质量、惯量与碰撞行为。
 */

import { TERRAIN_SLOT_COUNT } from "./config.js";
import { airWalls, rampFaces, rampVertices, terrainBoxes, terrainState, footballBoards, footballBallSpawn, footballGoalGeoms, FOOTBALL, FOOTBALL_BALL_BIT } from "./terrain-model.js";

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

// 网面接触参数预设：stiff 为默认（已验证能把球留在门内），soft 用于对比实验。
const NET_PRESETS = {
  stiff: { friction: "1.6 0.02 0.02", solref: "0.02 1", solimp: "0.95 0.99 0.0005" },
  soft: { friction: "0.9 0.02 0.02", solref: "0.05 1", solimp: "0.85 0.98 0.002" },
  bouncy: { friction: "0.6 0.02 0.02", solref: "0.02 1", solimp: "0.9 0.95 0.001" },
};
function netContactPreset() {
  if (typeof location === "undefined") return NET_PRESETS.stiff;
  const name = new URLSearchParams(location.search).get("netmode");
  return NET_PRESETS[name] || NET_PRESETS.stiff;
}

/** 球门碰撞开关：默认开启，?goalcol=0 可关掉用于对比测量。 */
export function goalCollisionEnabled() {
  if (typeof location === "undefined") return true;
  return new URLSearchParams(location.search).get("goalcol") !== "0";
}

/** 把当前地形碰撞组件写入场景 MJCF（浏览器环境，使用 DOMParser）。 */
export function terrainXml(xml) {
  const document = new DOMParser().parseFromString(xml, "text/xml");
  const worldbodies = document.querySelectorAll("worldbody");
  const worldbody = worldbodies[worldbodies.length - 1];
  // 保留一个明确的平地碰撞体，移除源场景中的重复平面。
  worldbody.querySelector('geom[name="floor"]')?.remove();
  const definitions = terrainBoxes();
  if (definitions.length > TERRAIN_SLOT_COUNT) throw new Error(`地形最多支持 ${TERRAIN_SLOT_COUNT} 个碰撞组件。`);
  definitions.forEach((definition, index) => {
    const isRamp = definition.type === "ramp";
    if (isRamp) {
      const asset = document.querySelector("asset") || document.documentElement.insertBefore(document.createElement("asset"), worldbody);
      const mesh = document.createElement("mesh");
      mesh.setAttribute("name", `simulator_ramp_${index}`);
      mesh.setAttribute("vertex", rampVertices(definition).join(" "));
      mesh.setAttribute("face", rampFaces.join(" "));
      asset.append(mesh);
    }
    const geom = document.createElement("geom");
    geom.setAttribute("name", `simulator_terrain_${index}`);
    geom.setAttribute("type", isRamp ? "mesh" : "box");
    geom.setAttribute("pos", `${definition.x} ${definition.y} ${definition.z}`);
    if (isRamp) {
      geom.setAttribute("mesh", `simulator_ramp_${index}`);
      geom.setAttribute("euler", `0 0 ${definition.yaw}`);
    } else {
      geom.setAttribute("size", `${definition.sx} ${definition.sy} ${definition.sz}`);
      geom.setAttribute("euler", `0 0 ${definition.yaw || 0}`);
    }
    geom.setAttribute("rgba", "0 0 0 0");
    geom.setAttribute("friction", "0.9 0.1 0.1");
    // Match MuJoCo's stable default contact response instead of the very
    // lightly damped direct-format values that previously allowed foot sink.
    geom.setAttribute("solref", "0.02 1");
    geom.setAttribute("solimp", "0.9 0.95 0.001");
    geom.setAttribute("contype", index < definitions.length ? "1" : "0");
    geom.setAttribute("conaffinity", index < definitions.length ? "1" : "0");
    worldbody.append(geom);
  });
  // 空气墙：四道不可见碰撞体，挡机器人（bit0）也挡球（bit0|BALL_BIT）。
  for (const wall of airWalls()) {
    const geom = document.createElement("geom");
    geom.setAttribute("type", "box");
    geom.setAttribute("pos", `${wall.x} ${wall.y} ${wall.z}`);
    geom.setAttribute("size", `${wall.sx} ${wall.sy} ${wall.sz}`);
    geom.setAttribute("rgba", "0 0 0 0");
    geom.setAttribute("contype", String(1 | FOOTBALL_BALL_BIT));
    geom.setAttribute("conaffinity", String(1 | FOOTBALL_BALL_BIT));
    geom.setAttribute("friction", "0.2 0.05 0.05");
    geom.setAttribute("solref", "0.02 1");
    geom.setAttribute("solimp", "0.9 0.95 0.001");
    worldbody.append(geom);
  }
  if (terrainState.kind === "football") {
    // 广告板：仅与球碰撞（BALL_BIT 通道），机器人穿过不受影响。
    for (const board of footballBoards()) {
      const geom = document.createElement("geom");
      geom.setAttribute("type", "box");
      geom.setAttribute("pos", `${board.x} ${board.y} ${board.z}`);
      geom.setAttribute("size", `${board.sx} ${board.sy} ${board.sz}`);
      geom.setAttribute("rgba", "0 0 0 0");
      geom.setAttribute("contype", String(FOOTBALL_BALL_BIT));
      geom.setAttribute("conaffinity", String(FOOTBALL_BALL_BIT));
      geom.setAttribute("friction", "0.9 0.1 0.1");
      geom.setAttribute("solref", "0.02 1");
      worldbody.append(geom);
    }
    // 球门：14 个静态盒体（2 门 x 7）。门框走 bit0|BALL_BIT（人和球都挡），
    // 球网只走 BALL_BIT（球被兜住，机器人不会卡在网里），并给更软的接触参数。
    if (goalCollisionEnabled()) {
      for (const goal of footballGoalGeoms()) {
        const geom = document.createElement("geom");
        geom.setAttribute("type", "box");
        geom.setAttribute("pos", `${goal.x} ${goal.y} ${goal.z}`);
        geom.setAttribute("size", `${goal.sx} ${goal.sy} ${goal.sz}`);
        geom.setAttribute("rgba", "0 0 0 0");
        if (goal.isNet) {
          geom.setAttribute("contype", String(FOOTBALL_BALL_BIT));
          geom.setAttribute("conaffinity", String(FOOTBALL_BALL_BIT));
          const net = netContactPreset();
          geom.setAttribute("friction", net.friction);
          geom.setAttribute("solref", net.solref);
          geom.setAttribute("solimp", net.solimp);
          geom.setAttribute("condim", "4");
        } else {
          geom.setAttribute("contype", String(1 | FOOTBALL_BALL_BIT));
          geom.setAttribute("conaffinity", String(1 | FOOTBALL_BALL_BIT));
          geom.setAttribute("friction", "0.9 0.1 0.1");
          geom.setAttribute("solref", "0.02 1");
          geom.setAttribute("solimp", "0.9 0.95 0.001");
        }
        worldbody.append(geom);
      }
    }
    // 足球：freejoint 动态刚体，可被机器人踢动；保留 bit0 以 resting 于地面。
    const ball = document.createElement("body");
    ball.setAttribute("name", "soccer_ball");
    ball.setAttribute("pos", footballBallSpawn().join(" "));
    const joint = document.createElement("freejoint");
    joint.setAttribute("name", "soccer_ball_free");
    ball.append(joint);
    const geom = document.createElement("geom");
    geom.setAttribute("name", "soccer_ball_geom");
    geom.setAttribute("type", "sphere");
    geom.setAttribute("size", String(FOOTBALL.ballR));
    // 迷你球（r 0.06）：约 0.16 kg，比 1 号球再轻一档，小机器人踢得动。
    geom.setAttribute("mass", "0.16");
    geom.setAttribute("rgba", "0.95 0.95 0.95 1");
    geom.setAttribute("contype", String(1 | FOOTBALL_BALL_BIT));
    geom.setAttribute("conaffinity", String(1 | FOOTBALL_BALL_BIT));
    geom.setAttribute("friction", "0.6 0.01 0.01");
    geom.setAttribute("solref", "0.02 1");
    ball.append(geom);
    worldbody.append(ball);
  }
  return new XMLSerializer().serializeToString(document);
}
