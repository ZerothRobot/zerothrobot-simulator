// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    从 MuJoCo 的约束力（efc_force）还原每个接触点的 6D 接触力（接触坐标系下）。
 *
 * 背景：
 *    @mujoco/mujoco 的 mj_contactForce 在当前绑定里会把结果数组写成全零
 *    （Node 实测：静置方块 efc_force 有值、mj_contactForce 返回 0），所以这里直接按锥类型换算，
 *    既不依赖那个封装，也省掉每个接触一次 WASM 调用。
 *
 * 换算规则（与 MuJoCo 的 mj_contactForce 一致）：
 *    - dim = 1（无摩擦）：法向力 = efc_force[address]
 *    - 棱锥锥（cone = 0）：2×(dim-1) 行，第 j 对的两行分别是"法向 ± 切向 j"；
 *      法向力 = Σ(f1 + f2)，切向 j = f1 - f2
 *    - 椭圆锥（cone = 1）：第 0 行是法向力，其后依次是切向/扭转/滚动
 */

export const CONE_PYRAMIDAL = 0;

/**
 * @param {ArrayLike<number>} efc data.efc_force
 * @param {number} address contact.efc_address（< 0 表示这个接触没有进入约束）
 * @param {number} dim contact.dim
 * @param {number} cone model.opt.cone（0 = 棱锥，1 = 椭圆）
 * @param {Float64Array|number[]} out 长度 6：法向力 + 两个切向力 + 三个力矩分量
 */
export function contactForceInFrame(efc, address, dim, cone, out) {
  for (let i = 0; i < 6; i += 1) out[i] = 0;
  if (!efc || !(address >= 0) || !(dim >= 1)) return out;
  if (dim === 1) {
    out[0] = efc[address];
    return out;
  }
  if (cone === CONE_PYRAMIDAL) {
    for (let j = 0; j < dim - 1; j += 1) {
      const f1 = efc[address + 2 * j];
      const f2 = efc[address + 2 * j + 1];
      out[0] += f1 + f2;
      out[j + 1] = f1 - f2;
    }
    return out;
  }
  for (let j = 0; j < dim; j += 1) out[j] = efc[address + j];
  return out;
}
