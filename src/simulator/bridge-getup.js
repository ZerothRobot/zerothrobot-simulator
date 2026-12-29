import { adjustBridgePreparation } from "./bridge-clearance.js";

// Mini3 serial ankle, get_up_contract/any_pose. All vectors use model order.
const clip = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const smooth = (x) => {
  const t = clip(x);
  return t ** 3 * (10 - 15 * t + 6 * t * t);
};
const maxAbs = (a) => Math.max(...a.map(Math.abs));
const distance = (a, b) => maxAbs(a.map((x, i) => x - b[i]));
const check = (ok, reason) => {
  if (!ok) throw new Error(reason);
};

export function sampleBridge(data) {
  const [a, b, c, d] = data.qpos.subarray(3, 7);
  return {
    q: Array.from(data.qpos.subarray(7, 28)),
    v: Array.from(data.qvel.subarray(6, 27)),
    w: Array.from(data.qvel.subarray(3, 6)),
    g: [2 * (a * c - b * d), -2 * (a * b + c * d), 2 * (b * b + c * c) - 1],
  };
}

export function routeBridge({ g }) {
  return g[0] >= 0.5 ? "F15L" : "K27";
}
export function settledBridge({ v, w, g }) {
  return (
    maxAbs(v) < 0.5 && Math.hypot(...w) < 0.25 && Math.abs(g[2]) <= Math.cos((31.8 * Math.PI) / 180) + 1e-12
  );
}

export function projectBridge(m, target) {
  const t = target.map((x, i) => clip(x, m.lo[i], m.hi[i]));
  const n = m.rad.length;
  for (const i of [4, 10]) {
    const x = t[i],
      y = i === 4 ? t[i + 1] : -t[i + 1];
    const k = Math.floor(((Math.atan2(y, x) + Math.PI) * n) / (2 * Math.PI)) % n;
    const angle = (k * 2 * Math.PI) / n - Math.PI,
      next = angle + (2 * Math.PI) / n;
    const px = m.rad[k] * Math.cos(angle),
      py = m.rad[k] * Math.sin(angle);
    const nx = m.rad[(k + 1) % n] * Math.sin(next) - py,
      ny = px - m.rad[(k + 1) % n] * Math.cos(next);
    const scale = Math.min(1, (px * nx + py * ny) / Math.max(1e-12, x * nx + y * ny));
    t[i] *= scale;
    t[i + 1] *= scale;
  }
  return t;
}

// Mirrored shoulder waypoints and leg timing, conditioned on the initial pose.
function plan(m, { q, g }, k) {
  const context = Math.abs(g[0]) < 0.5 ? 3 : g[0] < 0 ? 2 : Math.max(q[13], q[17]) < -1.6 ? 0 : 1;
  const w = m.W[context].map(Math.tanh),
    end = m.base[k],
    lat = g[1];
  const diff = q.map((x, i) => end[i] - x);
  const n = Math.trunc(clip(146 + 23 * maxAbs(diff) + 30 * w[0], 126, 300));
  const path = Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1),
      s = Math.sin(t * Math.PI) ** 2;
    const x = q.map((a, j) => a + smooth(t) * diff[j]);
    for (const j of [13, 17]) {
      const sign = j === 13 ? 1 : -1,
        leg = j === 13 ? 0 : 6;
      const pitch = q[j],
        yaw = sign * q[j + 2],
        high = smooth((-pitch - 0.65) / 1.35);
      const stuck = smooth((-yaw - 0.35) / 0.8) * smooth((1 - q[j + 3]) / 0.8) * (1 - high);
      const amp = Math.min(1, (Math.hypot(...diff.slice(j, j + 4)) + 0.1) * 0.75);
      const early = smooth((t + 0.15 * w[1] * s) / 0.45),
        late = smooth((t - 0.35 + 0.13 * w[2] * s) / 0.65);
      const via = [
        pitch + amp * w[3] * 0.6,
        sign * (0.94 + high * 0.42 + amp * w[4] * 0.62),
        sign * (yaw * 0.6 + w[5] * 0.93),
        0.65 + w[6] * 0.62,
      ];
      const mix = Math.min(1, high + stuck + amp * (0.36 + 0.32 * w[7]));
      const legAmp = Math.min(1, 0.22 + Math.hypot(...diff.slice(leg, leg + 4)));
      for (let a = 0; a < 4; a++) {
        const h = j + a,
          l = leg + a;
        const mid = q[h] + early * (via[a] - q[h]) + late * (end[h] - via[a]);
        x[h] += mix * (mid - x[h]);
        x[l] =
          q[l] +
          smooth(t + s * w[12 + a] * 0.18) * diff[l] +
          s * [0.42, 0.43 * sign, 0.45 * sign, 0.5][a] * w[16 + a] * legAmp;
      }
      x[j + 1] += sign * amp * w[8] * s * (t - 0.5) + smooth((t - 0.68) / 0.32) * 0.07 * w[11] * sign;
      x[j + 3] = Math.max(
        x[j + 3] + 0.32 * amp * w[9] * s,
        Math.min(q[j + 3] + 0.32 * smooth(t / 0.13), 0.005 + 0.2 * high * s),
      );
      x[j + 3] += smooth((t - 0.68) / 0.32) * (0.033 * w[10] + (j === 13 && !k ? 0.058 : 0));
      x[leg + 1] += 0.28 * s * w[20] * lat;
      x[leg + 3] = Math.min(x[leg + 3], Math.max(q[leg + 3] - 0.1 * smooth(t / 0.12), m.hi[leg + 3] - 0.08));
      for (const l of [leg + 4, leg + 5])
        x[l] *= 1 - (0.08 + 0.07 * w[21]) * smooth(t / 0.1) * (1 - smooth((t - 0.2) / 0.35));
    }
    x[12] += lat * w[22] * s * 0.7;
    return projectBridge(m, x);
  });
  return {
    path: adjustBridgePreparation(m, q, g, k, path, projectBridge),
    p: [0.28 * w[23], 0.4 * w[24], 0.24 * w[25], 0.22 * w[26], 0.018 * w[27], 0.63 + 0.23 * w[7]],
  };
}

// Shared by the 50 Hz sensor checks and the 500 Hz plant checks.
export function checkTravel(m, q, v, { travelTolerance = 1e-6, speedScale = 1 } = {}) {
  check(distance(projectBridge(m, q), q) <= travelTolerance, "travel");
  check(
    v.every((x, i) => (Math.abs(x) * 30) / Math.PI <= m.rpm[i] * speedScale),
    "speed",
  );
}

export function createBridgeRise(m, first, infer, feedbackLimits) {
  check(settledBridge(first), "moving");
  const k = Number(first.g[0] < m.route_prone_min_gx);
  const { path, p } = plan(m, first, k);
  const n = path.length,
    lead = m.lookahead_checks[k],
    shadow = m.shadow_frames[k];
  const samples = [],
    history = [];
  let fault = false,
    timestamp = null;
  let tick = 0,
    still = 0,
    index = 0,
    stable = 0,
    last = first.q;
  let prev = Array(21).fill(0),
    delayed,
    entry,
    held = false;
  function ready({ q, v, g, w }) {
    if (tick < n - lead) return false;
    const goal = path.at(-1);
    const good =
      (tick >= n || distance(goal, last) < 0.12) &&
      g[0] * (1 - 2 * k) > 0.9 &&
      maxAbs(v) < (k ? 0.5 : 0.6) &&
      Math.hypot(...w) < (k ? 0.25 : 0.3) &&
      Math.hypot(...q.map((x, i) => x - m.base[k][i])) < Math.sqrt(21) * 0.3 &&
      Math.hypot(...v) < Math.sqrt(21) * 0.25 &&
      distance(q, k ? last : goal) < (k ? 0.079 : 0.3);
    still = good ? still + 1 : 0;
    return still >= m.still_frames[k];
  }
  function prepare({ q, v, g }) {
    check(tick < n + 65, "prepare timeout");
    const j = Math.min(tick, n - 1),
      win = Math.sin((j / (n - 1)) * Math.PI) ** 2;
    const weight = k ? clip((tick - n + lead + 1) / 18) * p[5] : 0;
    return projectBridge(
      m,
      path[j].map((x, i) => {
        let u = x + weight * (q[i] - x);
        if (i === 14 || i === 18) u += p[0] * win * g[1];
        if (i === 12) u += p[1] * win * g[1];
        if (i === 1 || i === 7) u += p[2] * win * g[1];
        if ([16, 20, 13, 17].includes(i)) u += win * (p[3] * (x - q[i]) - p[4] * v[i]);
        const dr = i < 13 ? 0.32 : 0.28;
        return clip(clip(u, q[i] - dr, q[i] + dr), last[i] - 0.06, last[i] + 0.06);
      }),
    );
  }
  async function rise(sample) {
    const { q, v, g, w } = sample;
    const imu = k ? sample : delayed;
    delayed = sample;
    const frame = [q.map((x, i) => x - m.q0[i]), v, imu.w, imu.g, prev];
    if (!index) history.push(...Array(10).fill(frame));
    else {
      history.shift();
      history.push(frame);
    }
    const hist = new Float32Array(frame.flatMap((_, i) => history.flatMap((f) => f[i])));
    prev = Array.from(await infer(hist, index));
    check(prev.length === 21 && prev.every(Number.isFinite), "invalid action");
    const j = index++;
    if (j < shadow) return; // Only raw actions feed the next history frame.
    const t = clip((j - shadow) / m.blend_frames);
    let u = entry.map((x, i) => x + t * t * (3 - 2 * t) * (m.q0[i] + 0.25 * prev[i] - x));
    if (!k) u = projectBridge(m, u);
    for (const i of [4, 10]) u[i] = Math.max(u[i], (-23 * Math.PI) / 180 + 0.014 * Math.max(0, -v[i]));
    if (k) u[8] = Math.min(u[8], (82 * Math.PI) / 180 - 0.012 * Math.max(0, v[8]));
    else
      for (const i of [13, 17]) {
        const upper = q[i] + (8.9 + m.kd[i] * v[i]) / m.kp[i];
        u[i] = Math.min(u[i], Math.max(upper, last[i] - 0.16));
        u[i + 1] = clip(u[i + 1], last[i + 1] - 0.16, last[i + 1] + 0.16);
      }
    return projectBridge(m, u);
  }
  return {
    get phase() {
      return held ? "hold" : k && index > 400 ? "settling" : entry ? "rise" : "prepare";
    },
    async step(sample, ns) {
      check(!fault, "episode faulted");
      fault = true;
      check(
        Number.isFinite(ns) &&
          ns > 0 &&
          (timestamp === null || (ns > timestamp && ns - timestamp <= 60_000_000)),
        "stale feedback",
      );
      timestamp = ns;
      const { q, v, g, w } = sample;
      for (const [values, size] of [
        [q, 21],
        [v, 21],
        [g, 3],
        [w, 3],
      ]) {
        check(values.length === size && values.every(Number.isFinite), "invalid sensor");
      }
      const norm = Math.hypot(...g);
      check(norm > 0.98 && norm < 1.02, "invalid IMU");
      checkTravel(m, q, v, feedbackLimits);
      if (!entry && ready(sample)) {
        check(samples.length >= shadow + 1, "not enough feedback");
        delayed = samples.at(-shadow - 1);
        for (const prior of samples.slice(-shadow)) await rise(prior);
        samples.length = 0;
        entry = last;
      }
      if (!entry) {
        samples.push(sample);
        last = prepare(sample);
      } else {
        const count = k ? 400 : 368;
        if (index >= count) {
          check(g[2] < -0.85 && (held || index < 500), "unstable hold");
          index++;
        } else {
          const u = await rise(sample);
          if (index === shadow + 1) check(distance(u, last) < 0.08, "handover");
          last = u;
        }
        // K27 tests its frame counter before inference, F15L after inference.
        if (index >= count - 100 + k) {
          const good =
            g[2] < -0.9 &&
            maxAbs(v) < 0.6 &&
            maxAbs(w) < 0.35 &&
            [0, 6].every((i) => Math.abs(q[i]) < 0.65 && Math.abs(q[i + 3]) < 0.85);
          stable = good ? stable + 1 : 0;
          if (index >= count + (k ? 1 : 0)) {
            held ||= stable >= 26;
            check(k || stable >= 26, "unstable");
          }
        }
      }
      check(last.every(Number.isFinite) && distance(projectBridge(m, last), last) < 1e-6, "target range");
      tick++;
      fault = false;
      return last.slice();
    },
  };
}

// Four 2 ms substeps of actuator delay, with speed-dependent torque saturation.
export function applyBridgeRise(data, m, target, softStops = false) {
  // Optional simulator support while settling. Never change expert targets.
  const q = softStops && !target ? Array.from(data.qpos.subarray(7, 28)) : null;
  const safe =
    q &&
    projectBridge(
      m,
      q.map((x) => x * 1.12),
    ).map((x) => x / 1.12);
  for (let i = 0; i < 21; i++) {
    const v = data.qvel[6 + i],
      rpm = (v * 30) / Math.PI;
    const raw = target
      ? m.kp[i] * (target[i] - data.qpos[7 + i]) - m.kd[i] * v
      : -0.5 * v + (safe ? 85 * (safe[i] - q[i]) : 0);
    const cap = m.cap[i],
      slope = (m.rpm[i] - 120) / cap;
    data.ctrl[i] = clip(clip(raw, (-m.rpm[i] - rpm) / slope, (m.rpm[i] - rpm) / slope), -cap, cap);
  }
}

export function bridgeInference(ort, session, goals) {
  return async (hist, index) => {
    const feeds = {
      hist: new ort.Tensor("float32", hist, [1, 690]),
      goal: new ort.Tensor("float32", goals.subarray(index * 520, (index + 1) * 520), [1, 520]),
    };
    let result;
    try {
      result = await session.run(feeds);
      return result.act.data.slice();
    } finally {
      feeds.hist.dispose();
      feeds.goal.dispose();
      result?.act.dispose();
    }
  };
}
