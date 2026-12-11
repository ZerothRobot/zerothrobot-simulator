// 可玩性层：挑战（每日轮换 / 奖牌 / 纪录）+ 进球反馈 + 慢放 + 音效 + 表演入口 + 推倒再起身。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  CHALLENGES,
  dailyChallenge,
  dayKey,
  formatClock,
  formatSeconds,
  medalFor,
  readRecords,
  secondsUntilNextDay,
  writeRecords,
} from "../src/simulator/challenges.js";
import {
  SHOVE_FORCE_MAX,
  SHOVE_FULL_SPEED,
  SHOVE_MIN_RAMP,
  SHOVE_MIN_SPEED,
  SHOVE_SECONDS,
  SHOVE_TORQUE_IMPULSE,
  shoveForce,
  shoveRamp,
} from "../src/simulator/drag-force.js";
import { createFallTracker } from "../src/simulator/fall.js";

const root = new URL("..", import.meta.url);
const read = (relative) => readFileSync(new URL(relative, root), "utf8");

test("挑战：固定四条 + 每日一条，题面与时限自洽", () => {
  assert.equal(CHALLENGES.length, 4);
  for (const spec of CHALLENGES) {
    assert.ok(spec.id && spec.title && spec.brief, spec.id);
    assert.ok(spec.target >= 1 && spec.limit > 0, spec.id);
    // 奖牌线单调，且铜牌 = 时限（完成一定有牌）
    assert.ok(spec.medals[0] < spec.medals[1] && spec.medals[1] < spec.medals[2], spec.id);
    assert.equal(spec.medals[2], spec.limit, spec.id);
    // 进球类题面要说清是球；推倒类要说清是推倒
    assert.match(spec.brief, spec.kind === "stand-ups" ? /推倒/ : /球/, spec.id);
  }
});

test("挑战：每日挑战按日期轮换，同一天同一题、跨天换题", () => {
  const day = new Date(2026, 11, 6, 10, 30);
  const same = dailyChallenge(day);
  const again = dailyChallenge(new Date(2026, 11, 6, 23, 59));
  assert.equal(same.id, again.id);
  assert.equal(same.id, `daily-${dayKey(day)}`);
  assert.equal(same.daily, true);
  // 奖牌按时限折算，铜牌 = 时限
  assert.equal(same.medals[2], same.limit);
  assert.ok(same.medals[0] < same.medals[1] && same.medals[1] < same.medals[2]);
  // 连续 5 天必须把题库走完一遍（5 道题轮换）
  const titles = new Set();
  for (let offset = 0; offset < 5; offset += 1) {
    titles.add(dailyChallenge(new Date(2026, 11, 6 + offset, 12)).title);
  }
  assert.equal(titles.size, 5);
  // 跨零点：id 与题面都换
  const next = dailyChallenge(new Date(2026, 11, 7, 0, 1));
  assert.notEqual(next.id, same.id);
  assert.notEqual(next.title, same.title);
});

test("挑战：奖牌判定与时间格式", () => {
  const spec = CHALLENGES.find((item) => item.id === "quick-goal");
  assert.equal(medalFor(spec, spec.medals[0]), "gold");
  assert.equal(medalFor(spec, spec.medals[0] + 0.5), "silver");
  assert.equal(medalFor(spec, spec.medals[2]), "bronze");
  assert.equal(medalFor(spec, spec.medals[2] + 1), null);
  assert.equal(formatClock(0), "00:00");
  assert.equal(formatClock(59), "00:59");
  assert.equal(formatClock(60), "01:00");
  assert.equal(formatClock(3661), "01:01:01");
  assert.equal(formatSeconds(12.34), "12.3 s");
});

test("挑战：纪录读写容错（隐私模式 / 坏 JSON 不抛）", () => {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, value),
  };
  assert.deepEqual(readRecords(storage), {});
  writeRecords({ "quick-goal": { best: 12.3, medal: "gold" } }, storage);
  assert.equal(readRecords(storage)["quick-goal"].medal, "gold");
  // 坏 JSON 与缺方法都退回空纪录
  store.set([...store.keys()][0], "{oops");
  assert.deepEqual(readRecords(storage), {});
  assert.deepEqual(readRecords({ getItem() { throw new Error("denied"); } }), {});
  assert.doesNotThrow(() => writeRecords({}, { setItem() { throw new Error("quota"); } }));
});

test("挑战：距下次刷新按本地零点算", () => {
  const noon = new Date(2026, 11, 6, 12, 0, 0);
  assert.equal(secondsUntilNextDay(noon), 12 * 3600);
  assert.equal(secondsUntilNextDay(new Date(2026, 11, 6, 23, 59, 30)), 30);
});

test("挑战：界面挂载点齐全（页签 / 追踪条 / 结算卡 / 记分牌 / 速度 / 声音 / 进球反馈）", () => {
  const html = read("index.html");
  for (const id of [
    "libChallenge", "challengeDaily", "challengeList", "showChips",
    "challengeHud", "challengeHudTitle", "challengeHudProgress", "challengeHudTimer", "challengeHudAbort",
    "challengeResult", "challengeResultKicker", "challengeResultTitle", "challengeResultLine", "challengeResultNote",
    "challengeRetry", "challengeClose",
    "scoreBoard", "scoreValue", "speedChip", "hudSound",
    "goalBanner", "goalBannerCount", "confetti",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  // 桌面坞与移动抽屉都要有「挑战」页签
  assert.match(html, /data-lib="challenge" aria-selected="false"/);
  assert.match(html, /data-lib="challenge" aria-expanded="false"/);
  // 样式与模块都要真的被引用
  assert.match(read("src/simulator/style.css"), /@import "\.\/ui\/play\.css"/);
  assert.match(read("src/simulator/main.js"), /createChallenges/);
  assert.match(read("src/simulator/main.js"), /challenges\.tick\(actualPolicyDt\)/);
  assert.match(read("src/simulator/main.js"), /challenges\.onGoal/);
});

test("慢放：只缩放策略拍的墙钟间隔，步长不动", () => {
  const main = read("src/simulator/main.js");
  assert.match(main, /period: \(\) => \(actualPolicyDt \* 1000\) \/ simSpeed/);
  assert.match(main, /const SIM_SPEEDS = \[1, 0\.5, 0\.25\]/);
  // 音效：进球 / 挑战结算都接上，且第一次手势才建 AudioContext
  assert.match(main, /sound\.goal\(\)/);
  assert.match(main, /sound\.unlock\(\)/);
  assert.match(read("src/simulator/sound.js"), /AudioContext/);
});

test("表演：四动作一键入口 + 跨机型原地重建（不再整页刷新）", () => {
  const main = read("src/simulator/main.js");
  assert.match(main, /async function playShow\(motionId\)/);
  // 跨机型：原地重建场景后走动作下拉那条现成链路，不再把 motion 写进 URL 重载。
  assert.match(main, /await loadSelection\("bridge", "bridgeMotion"\)/);
  assert.match(main, /await applyMotionClip\(\)/);
  assert.doesNotMatch(main, /searchParams\.set\("motion"/);
  // 深链照旧：分享出去的 ?motion= 链接开机仍然直接开播。
  assert.match(main, /new URLSearchParams\(location\.search\)\.get\("motion"\)/);
  const config = read("src/simulator/config.js");
  for (const title of ["蒙古舞", "霹雳舞", "后空翻", "团身后空翻"]) {
    assert.ok(config.includes(title), title);
  }
});

test("推倒：手势速度 → 冲量；慢拖不推、抓低不推、角冲量恒定", () => {
  // 慢于阈值是"牵着走"：不推
  assert.equal(shoveRamp(600), 0);
  assert.equal(shoveRamp(SHOVE_MIN_SPEED - 1), 0);
  assert.equal(shoveRamp(NaN), 0);
  // 过阈值就有保底冲量，快到满速就是满力
  assert.ok(shoveRamp(SHOVE_MIN_SPEED) >= SHOVE_MIN_RAMP);
  assert.equal(shoveRamp(SHOVE_FULL_SPEED), 1);
  assert.equal(shoveRamp(99999), 1);
  assert.ok(shoveRamp(SHOVE_MIN_SPEED) < shoveRamp((SHOVE_MIN_SPEED + SHOVE_FULL_SPEED) / 2));
  // 抓得越高需要的力越小（力矩 = 力 × 力臂）
  const high = shoveForce({ speed: 4000, lever: .62, weight: 98 });
  const low = shoveForce({ speed: 4000, lever: .45, weight: 98 });
  assert.ok(high > 0 && low > high, `${high} vs ${low}`);
  assert.ok(Math.abs(high * .62 * SHOVE_SECONDS - SHOVE_TORQUE_IMPULSE) < 1e-9);
  // 抓得太低：需要的力超过上限，不推（只会踉跄）
  assert.equal(shoveForce({ speed: 4000, lever: .1, weight: 98 }), 0);
  assert.ok(shoveForce({ speed: 4000, lever: .1, weight: 98, forceMax: SHOVE_FORCE_MAX * 10 }) > 0);
  // 慢拖 / 没体重 / 没力臂：都不推
  assert.equal(shoveForce({ speed: 400, lever: .62, weight: 98 }), 0);
  assert.equal(shoveForce({ speed: 4000, lever: .62, weight: 0 }), 0);
  assert.equal(shoveForce({ speed: 4000, lever: 0, weight: 98 }), 0);
});

test("倒地 / 起身：只有真正倒地与连续站直才给事件", () => {
  const fall = createFallTracker();
  // 站着：不理
  assert.equal(fall.update(1, 0), null);
  assert.equal(fall.update(.9, .5), null);
  assert.equal(fall.phase, "up");
  // 倒地
  const fell = fall.update(.2, 1);
  assert.equal(fell.type, "fell");
  assert.equal(fall.phase, "down");
  // 撑起来晃一下又倒回去：不算起身
  assert.equal(fall.update(.95, 1.3), null);
  assert.equal(fall.phase, "rising");
  assert.equal(fall.update(.3, 1.5), null);
  assert.equal(fall.phase, "down");
  // 连续站直 standSeconds 才算起来，用时从倒地那一刻算起
  assert.equal(fall.update(.95, 2), null);
  assert.equal(fall.update(.95, 2.3), null);
  const stood = fall.update(.95, 2.7);
  assert.equal(stood.type, "stood");
  assert.ok(Math.abs(stood.seconds - 1.7) < 1e-9, String(stood.seconds));
  assert.equal(fall.stats.falls, 1);
  assert.equal(fall.stats.standUps, 1);
  assert.equal(fall.stats.bestSeconds, stood.seconds);
  // 复位：状态归零、计数保留（那是这一场的成绩）
  fall.update(.1, 4);
  fall.reset();
  assert.equal(fall.phase, "up");
  assert.equal(fall.stats.falls, 2);
  // 非法读数不炸
  assert.equal(fall.update(NaN, 5), null);
  assert.equal(fall.update(.1, NaN), null);
});

test("推倒再起身：界面挂载点与接线", () => {
  const html = read("index.html");
  for (const id of ["fallHud", "fallHudText", "fallHudClock", "fallHudCount"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  const main = read("src/simulator/main.js");
  assert.match(main, /function startShove/);
  assert.match(main, /function applyShove/);
  assert.match(main, /function maybeShove/);
  assert.match(main, /trackFall\(\)/);
  assert.match(main, /challenges\.onStand\?\.\(\)/);
  // 推倒只对开了开关的机型生效
  assert.match(read("src/simulator/config.js"), /shove: true/);
  assert.match(read("src/simulator/ui/play.css"), /\.fall-hud/);
  assert.match(read("src/simulator/sound.js"), /fall\(\)/);
  assert.match(read("src/simulator/sound.js"), /stand\(\)/);
});
