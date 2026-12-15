// 音效：全部用 WebAudio 现场合成，不带任何音频文件（部署包不用多一字节）。
// 浏览器要求先有用户手势才能出声，所以 AudioContext 推迟到第一次 pointerdown / keydown 才建。

const STORE_KEY = "zeroth-simulator-sound-v1";

export function createSound() {
  let ctx = null;
  let enabled = true;
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw !== null) enabled = raw !== "0";
  } catch { /* 隐私模式下读不到就按默认开 */ }

  function context() {
    if (!enabled) return null;
    if (!ctx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      try { ctx = new Ctor(); } catch { return null; }
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  // 一个带包络的振荡器音：起音快、衰减快，避免"电子蜂鸣"感。
  function tone({ freq, to = freq, type = "sine", dur = .18, gain = .1, delay = 0 }) {
    const audio = context();
    if (!audio) return;
    const t0 = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const amp = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (to !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
    amp.gain.setValueAtTime(.0001, t0);
    amp.gain.exponentialRampToValueAtTime(gain, t0 + .012);
    amp.gain.exponentialRampToValueAtTime(.0001, t0 + dur);
    osc.connect(amp).connect(audio.destination);
    osc.start(t0);
    osc.stop(t0 + dur + .02);
  }

  // 一撮带通噪声：垫在音下面，添一点"撞击 / 欢呼"的质感。
  function noise({ dur = .12, gain = .08, delay = 0, freq = 900, q = .8 }) {
    const audio = context();
    if (!audio) return;
    const t0 = audio.currentTime + delay;
    const frames = Math.max(1, Math.floor(audio.sampleRate * dur));
    const buffer = audio.createBuffer(1, frames, audio.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < frames; index += 1) channel[index] = (Math.random() * 2 - 1) * (1 - index / frames);
    const source = audio.createBufferSource();
    source.buffer = buffer;
    const filter = audio.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = freq;
    filter.Q.value = q;
    const amp = audio.createGain();
    amp.gain.value = gain;
    source.connect(filter).connect(amp).connect(audio.destination);
    source.start(t0);
  }

  let lastKick = 0;
  return {
    get enabled() { return enabled; },
    setEnabled(value) {
      enabled = Boolean(value);
      try { localStorage.setItem(STORE_KEY, enabled ? "1" : "0"); } catch { /* 存不了就只在本次会话有效 */ }
      if (enabled) context();
      return enabled;
    },
    // 第一次用户手势时调用：建好上下文，之后就能出声。
    unlock() { if (enabled) context(); },
    // 球被踢到：低频一声闷响 + 一点高频噪声。
    kick() {
      const now = performance.now();
      if (now - lastKick < 140) return;
      lastKick = now;
      tone({ freq: 170, to: 70, dur: .11, gain: .14 });
      noise({ dur: .05, gain: .05, freq: 1400 });
    },
    goal() {
      noise({ dur: .35, gain: .06, freq: 2400, q: .5 });
      tone({ freq: 660, dur: .16, gain: .09 });
      tone({ freq: 880, dur: .16, gain: .09, delay: .11 });
      tone({ freq: 1320, dur: .34, gain: .08, delay: .22 });
    },
    win() {
      [523, 659, 784, 1047].forEach((freq, index) => tone({ freq, type: "triangle", dur: .22, gain: .09, delay: index * .09 }));
    },
    fail() {
      tone({ freq: 300, to: 150, type: "triangle", dur: .32, gain: .09 });
    },
    // 倒地：一声闷响 + 一点落地噪声。
    fall() {
      tone({ freq: 120, to: 46, type: "triangle", dur: .26, gain: .16 });
      noise({ dur: .16, gain: .07, freq: 520, q: .6 });
    },
    // 自己站起来：两个上行音，比进球轻，别抢戏。
    stand() {
      tone({ freq: 520, to: 660, type: "triangle", dur: .12, gain: .07 });
      tone({ freq: 780, to: 990, type: "triangle", dur: .18, gain: .07, delay: .1 });
    },
    // 开关类的小确认音。
    blip() {
      tone({ freq: 880, dur: .09, gain: .06 });
    },
  };
}
