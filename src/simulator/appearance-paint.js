// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    外观着色规则的**解析形式**：与 roborigo-appearance/tools/appearance_paint.py
 *    逐条对应（图案 > 区域 > 色带 > 底色、同一套包围盒归一化、同一套优先级）。
 *
 *    渲染不再往几何上烘顶点色：`paintMaterial()` 把规则打包成 uniform，
 *    由 `appearance-rules.js` 注入的着色器逐片元求值。好处是
 *    - 颜色边界是解析曲线，跟网格疏密无关，屏幕上没有锯齿；
 *    - 切皮肤不重建几何，显存和主线程都省了。
 *
 *    导出端（3MF/STL）走的是"按同一条边界切几何"的路线，两边参数同源：
 *    屏幕上是解析曲线，模型上是同一条曲线的折线逼近（误差 < 0.1 mm）。
 */

export const PLANE_AXES = { x: ["y", "z"], y: ["x", "z"], z: ["x", "y"] };
export const AXIS_INDEX = { x: 0, y: 1, z: 2 };
/** 把一条规则（零件配色）整理成可供 shader / 测试使用的普通对象。 */
export class PartPaint {
  /**
   * @param {object} part {color, blocks, regions, decals}
   * @param {number[]} low 零件包围盒最小角
   * @param {number[]} high 零件包围盒最大角
   */
  constructor(part, low, high) {
    this.base = String(part.color).toLowerCase();
    this.low = [Number(low[0]), Number(low[1]), Number(low[2])];
    this.high = [Number(high[0]), Number(high[1]), Number(high[2])];
    this.span = [0, 1, 2].map((i) => Math.max(1e-6, this.high[i] - this.low[i]));
    this.blocks = (part.blocks || []).map((block) => ({
      axis: AXIS_INDEX[block.axis || "z"],
      from: Number(block.from),
      to: Number(block.to),
      color: String(block.color).toLowerCase(),
    }));
    this.regions = (part.regions || []).map((region) => this.#region(region));
    this.decals = (part.decals || []).map((decal) => this.#decal(decal));
    this.textures = (part.textures || []).map((texture) => {
      const axis = texture.axis || "z";
      const axisIndex = AXIS_INDEX[axis];
      const [uAxis, vAxis] = PLANE_AXES[axis];
      const center = texture.center || [0, 0];
      const size = texture.size || [.02, .02];
      return {
        axis: axisIndex,
        u: AXIS_INDEX[uAxis],
        v: AXIS_INDEX[vAxis],
        face: texture.side === "-" ? this.low[axisIndex] : this.high[axisIndex],
        depth: this.span[axisIndex] * .5,
        center: [Number(center[0]), Number(center[1])],
        size: [Math.max(1e-6, Number(size[0])), Math.max(1e-6, Number(size[1]))],
        src: String(texture.src),
      };
    });
    // 可选：只给命中的涂装区域覆盖 PBR，未命中的零件底色仍使用材质自身档位。
    // 用于黑色面罩/黑色手部的局部反光，不把银色头壳或前臂一起变成镜面。
    this.finish = part.finish ? {
      roughness: Number(part.finish.roughness),
      metalness: Number(part.finish.metalness),
    } : null;
  }

  get hasRules() {
    return this.blocks.length > 0 || this.regions.length > 0 || this.decals.length > 0 || this.textures.length > 0;
  }

  #region(region) {
    const kind = region.type || "box";
    const center = region.center || [0, 0, 0];
    const item = { kind, c: [Number(center[0]), Number(center[1]), Number(center[2])], color: String(region.color).toLowerCase() };
    if (kind === "sphere") {
      item.radius = Number(region.radius ?? 0.28);
    } else if (kind === "cylinder") {
      item.axis = AXIS_INDEX[region.axis || "z"];
      item.radius = Number(region.radius ?? 0.28);
      item.height = Number(region.height ?? 1);
    } else {
      const size = region.size || [0.6, 0.6, 0.6];
      item.half = [Number(size[0]) / 2, Number(size[1]) / 2, Number(size[2]) / 2];
    }
    return item;
  }

  #decal(decal) {
    const axis = decal.axis || "z";
    const axisIndex = AXIS_INDEX[axis];
    const [uAxis, vAxis] = PLANE_AXES[axis];
    const uIndex = AXIS_INDEX[uAxis];
    const vIndex = AXIS_INDEX[vAxis];
    const sign = decal.side === "-" ? -1 : 1;
    const face = sign > 0 ? this.high[axisIndex] : this.low[axisIndex];
    const spanU = this.span[uIndex];
    const spanV = this.span[vIndex];
    // 图案尺寸按零件"最短两边"取基准，与导出端同一个公式。
    const baseSize = Math.min(spanU, spanV);
    const sizeU = baseSize * Number(decal.size ?? 0.2) / spanU;
    const sizeV = decal.aspect
      ? sizeU * spanU / (spanV * Number(decal.aspect))
      : sizeU * spanU / spanV;
    return {
      shape: decal.shape || "circle",
      axis: axisIndex,
      u: uIndex,
      v: vIndex,
      face,
      // 该轴"前半空间"：图案沿曲面包到轮廓，不在 14% 深度处被切断。
      depth: this.span[axisIndex] * 0.5,
      centerU: Number(decal.u ?? 0),
      centerV: Number(decal.v ?? 0),
      radiusU: Math.max(1e-6, sizeU / 2),
      radiusV: Math.max(1e-6, sizeV / 2),
      inner: Number(decal.inner ?? 0.62),
      color: String(decal.color).toLowerCase(),
    };
  }

  /**
   * 标量场：< 0 表示该点落在规则内（与导出端 appearance_cut.py 的场同号）。
   * 顶点色/测试用它；渲染走着色器，公式完全一致。
   */
  fieldAt(x, y, z) {
    const n = [
      (x - this.low[0]) / this.span[0] - 0.5,
      (y - this.low[1]) / this.span[1] - 0.5,
      (z - this.low[2]) / this.span[2] - 0.5,
    ];
    const p = [x, y, z];
    let worst = Infinity;
    for (const decal of this.decals) {
      let value = Math.abs(p[decal.axis] - decal.face) - decal.depth;
      const du = (n[decal.u] - decal.centerU) / decal.radiusU;
      const dv = (n[decal.v] - decal.centerV) / decal.radiusV;
      if (decal.shape === "rounded") {
        const radius = .36;
        const qx = Math.abs(du) - (1 - radius);
        const qy = Math.abs(dv) - (1 - radius);
        const rounded = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
        return Math.max(value, rounded * Math.min(decal.radiusU * this.span[decal.u], decal.radiusV * this.span[decal.v]));
      }
      if (decal.shape === "square" || decal.shape === "bar") {
        value = Math.max(value, Math.abs(p[decal.u] - this.low[decal.u] - (decal.centerU + 0.5) * this.span[decal.u]),
          Math.abs(p[decal.v] - this.low[decal.v] - (decal.centerV + 0.5) * this.span[decal.v]) - decal.radiusV * this.span[decal.v]);
        return value; // 方/条是凸的，可以直接返回
      }
      const radius = Math.sqrt(du * du + dv * dv);
      value = Math.max(value, (radius - 1) * Math.min(decal.radiusU * this.span[decal.u], decal.radiusV * this.span[decal.v]));
      if (decal.shape === "ring") {
        value = Math.max(value, (decal.inner - radius) * Math.min(decal.radiusU * this.span[decal.u], decal.radiusV * this.span[decal.v]));
      }
      worst = Math.min(worst, value);
      if (value < 0) return value;
    }
    for (const region of this.regions) {
      const dx = n[0] - region.c[0];
      const dy = n[1] - region.c[1];
      const dz = n[2] - region.c[2];
      let value;
      if (region.kind === "sphere") {
        value = Math.sqrt(dx * dx + dy * dy + dz * dz) - region.radius;
      } else if (region.kind === "cylinder") {
        const radial = region.axis === 0 ? Math.sqrt(dy * dy + dz * dz)
          : region.axis === 1 ? Math.sqrt(dx * dx + dz * dz)
            : Math.sqrt(dx * dx + dy * dy);
        const axial = region.axis === 0 ? dx : region.axis === 1 ? dy : dz;
        value = Math.max(radial - region.radius, Math.abs(axial) - region.height / 2);
      } else {
        value = Math.max(Math.abs(dx) - region.half[0], Math.abs(dy) - region.half[1], Math.abs(dz) - region.half[2]);
      }
      worst = Math.min(worst, value);
      if (value < 0) return value;
    }
    for (const block of this.blocks) {
      const t = (p[block.axis] - this.low[block.axis]) / this.span[block.axis];
      const value = Math.max(block.from - t, t - block.to);
      worst = Math.min(worst, value);
      if (value < 0) return value;
    }
    return worst === Infinity ? 1 : worst;
  }

  /** 该点最终该用的颜色（小写 #rrggbb）。 */
  colorAt(x, y, z) {
    const { low, span } = this;
    const p = [x, y, z];
    const n = [
      (x - low[0]) / span[0] - 0.5,
      (y - low[1]) / span[1] - 0.5,
      (z - low[2]) / span[2] - 0.5,
    ];

    // 1) 表面图案：先卡"贴在指定面附近"，再比形状。
    for (const decal of this.decals) {
      if (Math.abs(p[decal.axis] - decal.face) > decal.depth) continue;
      const du = (n[decal.u] - decal.centerU) / decal.radiusU;
      const dv = (n[decal.v] - decal.centerV) / decal.radiusV;
      const shape = decal.shape;
      if (shape === "rounded") {
        const radius = .36;
        const qx = Math.abs(du) - (1 - radius);
        const qy = Math.abs(dv) - (1 - radius);
        const rounded = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
        if (rounded <= 0) return decal.color;
        continue;
      }
      if (shape === "square" || shape === "bar") {
        if (Math.abs(du) <= 1 && Math.abs(dv) <= 1) return decal.color;
        continue;
      }
      const distance = Math.sqrt(du * du + dv * dv);
      if (shape === "ring") {
        if (distance <= 1 && distance >= decal.inner) return decal.color;
      } else if (distance <= 1) {
        return decal.color;
      }
    }

    // 2) 体积区域。
    for (const region of this.regions) {
      const dx = n[0] - region.c[0];
      const dy = n[1] - region.c[1];
      const dz = n[2] - region.c[2];
      if (region.kind === "sphere") {
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) <= region.radius) return region.color;
      } else if (region.kind === "cylinder") {
        let radial;
        let axial;
        if (region.axis === 0) { radial = Math.sqrt(dy * dy + dz * dz); axial = dx; }
        else if (region.axis === 1) { radial = Math.sqrt(dx * dx + dz * dz); axial = dy; }
        else { radial = Math.sqrt(dx * dx + dy * dy); axial = dz; }
        if (radial <= region.radius && Math.abs(axial) <= region.height / 2) return region.color;
      } else if (Math.abs(dx) <= region.half[0] && Math.abs(dy) <= region.half[1] && Math.abs(dz) <= region.half[2]) {
        return region.color;
      }
    }

    // 3) 轴向色带。
    for (const block of this.blocks) {
      const t = (p[block.axis] - low[block.axis]) / span[block.axis];
      if (t >= block.from && t <= block.to) return block.color;
    }

    return this.base;
  }
}

/** 把规则打包成着色器需要的定长数组（见 appearance-rules.js 的 GLSL 声明）。 */
export function shaderUniforms(paint) {
  const blocks = paint.blocks.map((block) => ({
    axis: block.axis, from: block.from, to: block.to, color: hexToRgb(block.color),
  }));
  const regions = paint.regions.map((region) => ({
    kind: region.kind === "sphere" ? 1 : region.kind === "cylinder" ? 2 : 0,
    axis: region.axis ?? 2,
    center: region.c.slice(),
    half: region.half ? region.half.slice() : [0, 0, 0],
    radius: region.radius ?? 0,
    height: region.height ?? 0,
    color: hexToRgb(region.color),
  }));
  const decals = paint.decals.map((decal) => ({
    shape: decal.shape === "ring" ? 1 : decal.shape === "square" || decal.shape === "bar" ? 2 : decal.shape === "rounded" ? 3 : 0,
    axis: decal.axis,
    u: decal.u,
    v: decal.v,
    face: decal.face,
    depth: decal.depth,
    center: [decal.centerU, decal.centerV],
    radius: [decal.radiusU, decal.radiusV],
    inner: decal.inner,
    color: hexToRgb(decal.color),
  }));
  const textures = paint.textures.map((texture) => ({
    axis: texture.axis,
    u: texture.u,
    v: texture.v,
    face: texture.face,
    depth: texture.depth,
    center: texture.center.slice(),
    size: texture.size.slice(),
    src: texture.src,
  }));
  return {
    low: paint.low.slice(),
    span: paint.span.slice(),
    base: hexToRgb(paint.base),
    finish: paint.finish ? { ...paint.finish } : null,
    blocks,
    regions,
    decals,
    textures,
  };
}

function hexToRgb(hex) {
  const value = String(hex).replace("#", "");
  return [
    parseInt(value.slice(0, 2), 16) / 255,
    parseInt(value.slice(2, 4), 16) / 255,
    parseInt(value.slice(4, 6), 16) / 255,
  ];
}
