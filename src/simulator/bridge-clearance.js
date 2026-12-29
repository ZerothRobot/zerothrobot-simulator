// V5 preparation only. All routing inputs are measured once at entry.
const offsets = {
  wrist: [
    0.23413556306304326, 0.27443027244706897, 0.28330593803104276, 0.019574775336476988, -0.21579259700631523,
    0.4856198599985694, -0.2472199669020402, 0.1139146009780197,
  ],
  side: [
    0.08313302253074867, 0.314751493544745, 0.38405498018445183, 0.0866382019886228, 0.17019363645388147,
    0.04311790892409506, -0.09625643548751012, -0.04464469205684509,
  ],
  chest: [
    -0.48913700755159467, 0.15568170349587462, 0.039564863899492764, 0.01395007886621667, 0.2023576381809697,
    0.1357621010205396, -0.09932834034405551, -0.3378455550986039, 0.4214234789068756, -0.55,
    -0.16055946982123678, 0.18057028011324183,
  ],
  back: [
    -0.1677525812376972, 0.45040358532402175, -0.23919411409150174, -0.1549223122185898,
    -0.026798552024974182, 0.05537107568423674, 0.23306530186379532, 0.218891564251881, -0.20810308705079603,
    -0.17201021157904706, 0.03305780427007351, 0.1924919661532,
  ],
  legs: [
    -0.11, -0.0010081682526742511, -0.01649919552610369, -0.010927170696083684, 0.0106874695858804,
    -0.00047655962036493964,
  ],
  palm: [
    0.20149789036272053, 0.45107906443689705, 0.3424516595722217, -0.0727826397192548, -0.06269742582577902,
    0.20975264720783166, -0.29893501616610585, 0.15182726860873882, 0.0031692314498412456,
    0.20567901343232803, 0.10456125926923249, 0.12340546040917416,
  ],
};

const ease = (x) => {
  const t = Math.max(0, Math.min(1, x));
  return t ** 3 * (10 + t * (-15 + 6 * t));
};
const dot = (a, b) => a.reduce((v, x, i) => v + x * b[i], 0);
function leg(q, sign) {
  const [p, r, h, k] = q.map((v, i) => (i === 1 || i === 2 ? v * sign : v));
  const [cp, cr, ch, ck] = [p, r, h, k].map(Math.cos),
    [sp, sr, sh, sk] = [p, r, h, k].map(Math.sin);
  return [0, 1].map((a) => {
    let x = -0.012 + a * (0.004 * ck - 0.214 * sk),
      y = 0.01525 - a * 0.0135,
      z = -0.066 - a * (0.004 * sk + 0.214 * ck);
    [x, y, z] = [ch * x - sh * y - 0.0155, sh * x + ch * y, z - 0.09125];
    [x, y, z] = [x + 0.0155, cr * y - sr * z - 0.0007, sr * y + cr * z - 0.065];
    return [cp * x + sp * z, sign * (y + 0.0585), -sp * x + cp * z];
  });
}
function upperLeg(q, g) {
  if (g[0] > -0.8) return 0;
  const [lk, la] = leg(q.slice(0, 4), 1),
    [rk, ra] = leg(q.slice(6, 10), -1);
  const height = dot(
    rk.map((x, i) => x - lk[i]),
    g,
  );
  return la[1] >= ra[1] || Math.abs(height) < 0.045 ? 0 : Math.sign(height);
}
function armRoute(q, g, k) {
  if (k ? g[0] >= -0.68 : g[0] <= 0.68) return null;
  for (const sign of [1, -1]) {
    const i = sign === 1 ? 13 : 17;
    const angles = [q[i], sign * q[i + 1], sign * q[i + 2], q[i + 3], q[12]],
      s = angles.map(Math.sin),
      c = angles.map(Math.cos);
    const gravity = [g[0] * c[4] + g[1] * s[4], -g[0] * s[4] + g[1] * c[4], g[2]];
    const points = [0.14, 0.094, 0.04].map((t) => {
      let x = t * c[3],
        y = 0.0228 - 0.0223,
        z = -0.0491 - t * s[3];
      [x, y] = [c[2] * x - s[2] * y - 0.02085, s[2] * x + c[2] * y];
      [y, z] = [c[1] * y - s[1] * (z - 0.0779) + 0.0442, s[1] * y + c[1] * (z - 0.0779)];
      return [
        c[0] * (x + 0.0209) + s[0] * z - 0.0085,
        (y + 0.06515) * sign,
        -s[0] * (x + 0.0209) + c[0] * z + 0.19075,
      ];
    });
    const [x, y, z] = points[0],
      lateral = Math.abs(y),
      down = points.map((p) => dot(p, gravity)),
      yaw = angles[2],
      elbow = angles[3];
    if (!k && yaw < -0.8 && lateral < 0.092 && down[0] > 0.035) {
      if (down[2] > 0.026 && z > 0.045 && elbow < 0.53) return ["chest", sign];
      if (z < 0.081 && down[1] > 0.018 && elbow < 0.66) return ["palm", sign];
    }
    const under = Math.max(-q[1], q[7]) > 0.145 && lateral < 0.16;
    if (
      k &&
      elbow > 1.65 &&
      yaw > 0.86 &&
      x > -0.12 &&
      x < -0.018 &&
      (lateral < 0.127 || under) &&
      down[0] > 0.017 &&
      down[1] > -0.025
    )
      return ["back", sign];
  }
  return null;
}
function uncross(m, q, path, sign, project) {
  const a = sign === 1 ? 0 : 6,
    b = 6 - a,
    end = path.at(-1);
  return path.map((row, index) => {
    if (!index || index === path.length - 1) return row;
    const t = index / (path.length - 1),
      x = row.slice(),
      lift = ease(t / 0.226),
      lower = ease((t - 0.54) / 0.405);
    const open = ease((t - 0.099) / 0.413),
      settle = ease((t - 0.51) / 0.37);
    for (const [i, v] of [
      [a, -0.886],
      [a + 3, 0.642],
    ])
      x[i] = q[i] + lift * (v - q[i]) + lower * (end[i] - v);
    for (const [i, v] of [
      [a + 1, sign * 0.141],
      [b + 1, -sign * 0.19],
      [a + 2, -sign * 0.021],
    ])
      x[i] = q[i] + open * (v - q[i]) + settle * (end[i] - v);
    x[b] -= 0.004 * lift * (1 - lower);
    x[b + 3] += 0.045 * lift * (1 - lower);
    for (const i of [0, 1, 2, 3, 6, 7, 8, 9]) x[i] = Math.min(m.hi[i], Math.max(m.lo[i], x[i]));
    x[a + 1] +=
      sign * ease((-sign * q[a + 1] - 0.46) / 0.21) * 0.064 * ease(t / 0.086) * ease((0.35 - t) / 0.16);
    if (t >= 0.9) return x;
    const [up, down, knee, inward, off, advance] = offsets.legs;
    const high = ease(t / 0.163) * ease((0.56 - t) / 0.29),
      small = ease(t / 0.079) * ease((0.285 - t) / 0.172),
      compact = sign * 0.07 * (open - settle);
    x[a] += up * high + 0.09 * ease((t - 0.19) / 0.19) * ease((0.835 - t) / 0.345);
    x[a + 1] += sign * off * small - compact;
    x[a + 3] += knee * high;
    x[b] += down * high;
    x[b + 1] += compact - sign * advance * small;
    x[b + 3] += inward * high;
    return project(m, x);
  });
}
function adjustArm(x, q, m, t, [kind, sign]) {
  const i = sign === 1 ? 13 : 17,
    o = 30 - i;
  const [p, r, y, e, p2, r2, y2, e2, waist, other, roll, rate] = offsets[kind];
  const first = ease(t / rate) * ease((0.5 - t) / 0.277),
    second = ease((t - 0.085) / 0.23) * ease((0.84 - t) / 0.35);
  for (const [j, d, a, b] of [
    [i, 1, p, p2],
    [i + 1, sign, r, r2],
    [i + 2, sign, y, y2],
    [i + 3, 1, e, e2],
  ])
    x[j] += d * (a * first + b * second);
  x[12] += sign * waist * first;
  x[o] += other * first;
  x[o + 1] -= sign * roll * first;
  const yaw = q[i + 2],
    room = Math.min(m.hi[i + 2] - yaw, yaw - m.lo[i + 2]);
  x[i + 2] -=
    Math.sign(yaw) * 0.045 * ease((0.018 - room) / 0.014) * ease(t / 0.025) * ease((0.2 - t) / 0.095);
  if (kind === "back") {
    x[i + 3] -=
      0.034 * ease((0.035 - m.hi[i + 3] + q[i + 3]) / 0.03) * ease(t / 0.05) * ease((0.28 - t) / 0.156);
    const spread =
      ease((Math.max(-q[1], q[7]) - 0.115) / 0.106) * 0.225 * ease(t / 0.135) * ease((0.75 - t) / 0.38);
    x[1] += spread;
    x[7] -= spread;
  }
}
export function adjustBridgePreparation(m, q, g, k, path, project) {
  const sign = -q[15] > q[19] ? 1 : -1,
    i = sign === 1 ? 13 : 17;
  const wrist =
    !k &&
    g[0] > 0.5 &&
    q[i] > -1.4 &&
    q[i] < -0.47 &&
    sign * q[i + 1] < 0.23 &&
    sign * q[i + 2] < -0.9 &&
    q[i + 3] < 0.47;
  const side = k && Math.abs(g[1]) > 0.8 && Math.abs(q[12]) > 0.95 && g[2] > 0.01 && g[1] * q[12] < 0;
  const top = k && !side && upperLeg(q, g);
  if (top) return uncross(m, q, path, top, project);
  const route = !side && armRoute(q, g, k);
  if (!wrist && !side && !route) return path;
  // Wrist and spacing use different tie-breaking rules in the reference controller.
  const wristSign = q[19] > -q[15] ? -1 : 1;
  return path.map((row, index) => {
    const t = index / (path.length - 1);
    if (!index || t >= 0.95) return row;
    let x = row.slice();
    if (wrist) {
      const sign = wristSign,
        i = sign === 1 ? 13 : 17;
      const [p, r, y, e, p2, r2, e2, other] = offsets.wrist;
      const lift = ease(t / 0.28) * ease((0.78 - t) / 0.4),
        sweep = ease((t - 0.21) / 0.35) * ease((0.95 - t) / 0.27);
      x[i] += p * lift + p2 * sweep;
      x[i + 1] += sign * (r * lift + r2 * sweep);
      x[i + 2] += sign * y * lift;
      x[i + 3] += e * lift + e2 * sweep;
      x[30 - i] -= other * lift;
      x = project(m, x);
    }
    if (side) {
      const d = Math.sign(g[1]),
        a = d === 1 ? 13 : 17;
      const [waist, p, r, y, e, other, hip, knee] = offsets.side;
      const roll = ease(t / 0.28) * ease((0.85 - t) / 0.35),
        follow = ease((t - 0.08) / 0.3) * ease((0.95 - t) / 0.27);
      x[12] += d * waist * roll;
      x[a] += p * roll;
      x[a + 1] += d * r * roll;
      x[a + 2] += d * y * roll;
      x[a + 3] += e * roll;
      x[30 - a] += other * roll;
      for (const j of [0, 6]) {
        x[j] += hip * follow;
        x[j + 3] += knee * follow;
      }
      return project(m, x);
    }
    if (route && t < 0.9) {
      adjustArm(x, q, m, t, route);
      return project(m, x);
    }
    return x;
  });
}
