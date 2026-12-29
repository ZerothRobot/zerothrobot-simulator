import {
  applyBridgeRise,
  checkTravel,
  createBridgeRise,
  routeBridge,
  sampleBridge,
  settledBridge,
} from "./bridge-getup.js";

// Bridge integration requirements. Sample every physics substep. Count simulated time, never wall time or paused frames.
export function createRiseGate() {
  let since = null;
  return {
    reset() {
      since = null;
    },
    update(sample, time, centered) {
      if (!centered || !settledBridge(sample) || !Number.isFinite(time)) {
        since = null;
        return false;
      }
      if (since === null || time < since) since = time;
      return time - since >= 0.5 - 1e-10;
    },
  };
}

const FAST_RETRIES = 3;
const RETRY_COOLDOWN_SECONDS = 2;
const RETRYABLE_MOTION_ERRORS = new Set(["prepare timeout", "travel", "speed", "unstable", "unstable hold"]);
const SHOULDER_MARGIN_RAD = 0.02;
// Display simulation only. Impacts can push measured position and velocity
// beyond nominal limits. Command projection and motor saturation stay strict.
const SIM_FEEDBACK_LIMITS = { travelTolerance: Math.PI / 36, speedScale: 1.5 };

export function createBridgeRecovery(config, loadExpert) {
  const gate = createRiseGate();
  // The floating root precedes the 21 joints in policy order.
  const shoulders = ["left", "right"]
    .map(side => config.names?.indexOf(`${side}_shoulder_roll_joint`) ?? -1)
    .filter(i => i >= 0);
  let settled = false;
  let wasDragging = false;
  let episode, target, previous, pending, fault;
  let phase = "walk",
    retries = 0,
    retryAfter = 0,
    holdFrames = 0;
  function reset() {
    settled = false;
    wasDragging = false;
    phase = "walk";
    retries = 0;
    retryAfter = 0;
    clearEpisode();
  }
  function clearEpisode() {
    holdFrames = 0;
    episode = pending = target = previous = fault = null;
    gate.reset();
  }
  function stopEpisode(error, time) {
    // End the faulted episode. Only a fresh, fully gated pose can start another.
    if (episode && RETRYABLE_MOTION_ERRORS.has(error.message)) {
      retries++;
      // Repeated motion faults slow down the demo without locking out recovery.
      retryAfter = retries > FAST_RETRIES ? time + RETRY_COOLDOWN_SECONDS : 0;
      clearEpisode();
      phase = "waiting";
      return;
    }
    phase = "failed";
    fault = error;
    previous = target = null;
  }
  reset();
  return {
    reset,
    get phase() {
      return phase;
    },
    get error() {
      return fault;
    },
    get expert() {
      return pending?.name;
    },
    async update(data, centered, dragging = false) {
      const sample = sampleBridge(data);
      // Bridge can already be upright for several seconds before the expert
      // signals hold. A separate pull then starts a new disturbance, not
      // another failed attempt to recover from the original fall.
      if (dragging && !wasDragging && (phase === "rise" || phase === "settling") &&
          -sample.g[2] > 0.9 && data.qpos[2] > 0.39) {
        retries = 0;
      }
      wasDragging = dragging;
      // Once the expert confirms stable standing, a fresh pull belongs to
      // Walk. Skip only the simulator's extra hold and recheck tilt below.
      if (phase === "hold" && dragging) reset();
      if (phase === "walk") {
        if (-sample.g[2] > Math.cos((31.8 * Math.PI) / 180)) return false;
        phase = "waiting";
      }
      if (fault) return true;
      if (!episode) {
        if (!gate.update(sample, data.time, centered) || data.time < retryAfter) {
          phase = centered ? "waiting" : "center";
          return true;
        }
        const name = routeBridge(sample);
        if (pending?.name !== name) {
          const request = (pending = { name });
          loadExpert(name).then(
            (infer) => {
              request.infer = infer;
            },
            (error) => {
              request.error = error;
            },
          );
        }
        if (!pending.infer && !pending.error) {
          phase = "loading";
          return true;
        }
      }
      const request = pending;
      try {
        if (request.error) throw request.error;
        episode ??= createBridgeRise(config, sample, request.infer, SIM_FEEDBACK_LIMITS);
        const next = await episode.step(sample, Math.round(data.time * 1e9));
        if (pending !== request) return true;
        previous = target;
        target = next;
        phase = episode.phase;
        // Simulator handoff only. The contract itself remains in hold.
        if (phase === "hold" && ++holdFrames > 2 * config.policy_hz) {
          reset();
          return false;
        }
      } catch (error) {
        if (pending !== request) return true;
        stopEpisode(error, data.time);
      }
      return true;
    },
    control(data, substep, centered) {
      if (!episode) {
        const sample = sampleBridge(data);
        gate.update(sample, data.time, centered);
        if (!settled && settledBridge(sample)) settled = true;
      } else if (!fault && substep > 0) {
        const { q, v } = sampleBridge(data);
        try {
          checkTravel(config, q, v, SIM_FEEDBACK_LIMITS);
        } catch (error) {
          stopEpisode(error, data.time);
        }
      }
      applyBridgeRise(data, config, substep < 4 ? previous : target, !fault);
    },
    stepPhysics(mj, model, data) {
      if (fault || (episode ? phase !== "prepare" : !settled)) {
        return mj.mj_step(model, data);
      }
      // Engage either compliant stop before penetration, including during preparation.
      // Never change the measured pose, joint range or expert targets.
      const restore = [];
      try {
        for (const i of shoulders) {
          const q = data.qpos[7 + i];
          if (Math.min(q - config.lo[i], config.hi[i] - q) > SHOULDER_MARGIN_RAD) continue;
          const joint = i + 1;
          const original = model.jnt_margin[joint];
          if (original >= SHOULDER_MARGIN_RAD) continue;
          restore.push([joint, original]);
          model.jnt_margin[joint] = SHOULDER_MARGIN_RAD;
        }
        mj.mj_step(model, data);
      } finally {
        for (const [joint, margin] of restore) model.jnt_margin[joint] = margin;
      }
    },
  };
}
