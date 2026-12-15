// 挑战：把球场变成关卡。三条固定挑战 + 每天一条（按本地日期轮换，纪录按日期分开存）。
// 计时走仿真时间：暂停、慢放既不偷走时间也不白送时间。
// 进球由 main.js 的进球判定回调进来（onGoal）；关卡只有球场一种，不做距离类判定。


import { tr } from "./i18n.js";

const STORE_KEY = "zeroth-simulator-challenges-v1";

// medals：金牌 / 银牌 / 铜牌的时间上限（秒）。铜牌 = 时限本身，所以"完成"一定有牌。
export const CHALLENGES = [
  { id: "quick-goal", title: tr("闪电破门"), brief: tr("进 1 球，用时越短越好。"), kind: "goals", target: 1, limit: 60, medals: [12, 20, 60] },
  { id: "hat-trick", title: tr("帽子戏法"), brief: tr("60 秒内进 3 球。"), kind: "goals", target: 3, limit: 60, medals: [36, 48, 60] },
  { id: "both-sides", title: tr("左右开弓"), brief: tr("60 秒内，两个球门各进 1 球。"), kind: "both-goals", target: 2, limit: 60, medals: [34, 46, 60] },
  // 推倒再起身：抓高一点猛拽一下把它推倒，等它自己站起来才算一次（只推倒不算）。
  { id: "knock-down", title: tr("推倒再起身"), brief: tr("抓着上半身猛拽一下把它推倒，3 次都要等它自己站起来。"), kind: "stand-ups", target: 3, limit: 60, medals: [20, 32, 60] },
];

// 每日题库：按"今天是第几天"取模轮换，保证同一天所有人拿到同一题、第二天自动换。
const DAILY_POOL = [
  { title: tr("两球速攻"), brief: tr("45 秒内进 2 球。"), kind: "goals", target: 2, limit: 45 },
  { title: tr("四连击"), brief: tr("90 秒内进 4 球。"), kind: "goals", target: 4, limit: 90 },
  { title: tr("三十秒两球"), brief: tr("30 秒内进 2 球。"), kind: "goals", target: 2, limit: 30 },
  { title: tr("左右兼顾"), brief: tr("75 秒内，两个球门各进 1 球。"), kind: "both-goals", target: 2, limit: 75 },
  { title: tr("三球速攻"), brief: tr("50 秒内进 3 球。"), kind: "goals", target: 3, limit: 50 },
];

export const MEDAL_LABEL = { gold: tr("金"), silver: tr("银"), bronze: tr("铜") };

export function dayKey(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function dailyChallenge(date = new Date()) {
  const days = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
  const spec = DAILY_POOL[((days % DAILY_POOL.length) + DAILY_POOL.length) % DAILY_POOL.length];
  return { ...spec, id: `daily-${dayKey(date)}`, daily: true, medals: [Math.round(spec.limit * .45), Math.round(spec.limit * .7), spec.limit] };
}

export function medalFor(spec, seconds) {
  if (seconds <= spec.medals[0]) return "gold";
  if (seconds <= spec.medals[1]) return "silver";
  if (seconds <= spec.medals[2]) return "bronze";
  return null;
}

// 距下一次刷新（本地零点）还剩多少秒。
export function secondsUntilNextDay(date = new Date()) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  return Math.max(0, Math.floor((next.getTime() - date.getTime()) / 1000));
}

export function formatClock(seconds) {
  const total = Math.max(0, Math.ceil(seconds));
  const pad = (value) => String(value).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(total % 60)}` : `${pad(minutes)}:${pad(total % 60)}`;
}

export function formatSeconds(seconds) {
  return `${seconds.toFixed(1)} s`;
}

export function readRecords(storage = globalThis.localStorage) {
  try {
    const parsed = JSON.parse(storage?.getItem(STORE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function writeRecords(records, storage = globalThis.localStorage) {
  try { storage?.setItem(STORE_KEY, JSON.stringify(records)); } catch { /* 存不了就只在本次会话有效 */ }
}

export function createChallenges({ $, hooks, sound, celebrate, shows = [] }) {
  const records = readRecords();
  let run = null; // { spec, elapsed, goals, sides:Set, lastShown }
  let daily = dailyChallenge();
  let lastSpecId = null;
  let token = 0;

  const els = {
    daily: $("challengeDaily"),
    list: $("challengeList"),
    shows: $("showChips"),
    hud: $("challengeHud"),
    hudTitle: $("challengeHudTitle"),
    hudProgress: $("challengeHudProgress"),
    hudTimer: $("challengeHudTimer"),
    hudAbort: $("challengeHudAbort"),
    result: $("challengeResult"),
    resultKicker: $("challengeResultKicker"),
    resultTitle: $("challengeResultTitle"),
    resultLine: $("challengeResultLine"),
    resultNote: $("challengeResultNote"),
    retry: $("challengeRetry"),
    close: $("challengeClose"),
  };

  const progressOf = (state) => {
    if (state.spec.kind === "both-goals") return state.sides.size;
    if (state.spec.kind === "stand-ups") return state.standUps;
    return state.goals;
  };
  const progressText = (spec, value) => {
    if (spec.kind === "both-goals") return tr("球门 {0}/{1}", value, spec.target);
    if (spec.kind === "stand-ups") return tr("起身 {0}/{1}", value, spec.target);
    return tr("进球 {0}/{1}", value, spec.target);
  };

  function cardHtml(spec, { kicker = "", note = "" } = {}) {
    const record = records[spec.id];
    const running = run?.spec.id === spec.id;
    const medal = record?.medal ? `<i class="medal ${record.medal}">${MEDAL_LABEL[record.medal]}</i>` : "";
    const thresholds = ["gold", "silver", "bronze"]
      .map((name, index) => `<span class="ch-medal"><i class="medal ${name}">${MEDAL_LABEL[name]}</i>${spec.medals[index]} s</span>`)
      .join("");
    const label = running ? tr("进行中") : record ? tr("再来一次") : tr("开始");
    return `<article class="ch-card${spec.daily ? " is-daily" : ""}${running ? " is-running" : ""}" data-challenge="${spec.id}">
      <div class="ch-main">
        ${kicker ? `<p class="ch-kicker">${kicker}</p>` : ""}
        <h3 class="ch-title">${spec.title}</h3>
        <p class="ch-brief">${spec.brief}</p>
        <p class="ch-medals">${thresholds}</p>
        <p class="ch-meta"><span>${record ? tr("最佳 {0}", formatSeconds(record.best)) : tr("还没有成绩")}</span>${medal}${note ? `<span class="ch-note" data-challenge-countdown>${note}</span>` : ""}</p>
      </div>
      <button class="ch-go" data-challenge-go="${spec.id}"${running ? " disabled" : ""}>${label}</button>
    </article>`;
  }

  function paintTimer() {
    if (!run || !els.hudTimer) return;
    const left = Math.max(0, run.spec.limit - run.elapsed);
    els.hudTimer.textContent = formatClock(left);
    els.hudTimer.classList.toggle("is-low", left <= 10);
  }

  function paintHud() {
    if (!els.hud) return;
    if (!run) { els.hud.hidden = true; return; }
    els.hud.hidden = false;
    els.hudTitle.textContent = run.spec.title;
    els.hudProgress.textContent = progressText(run.spec, progressOf(run));
    paintTimer();
  }

  function paint() {
    if (els.daily) {
      els.daily.innerHTML = cardHtml(daily, { kicker: tr("今日挑战 · {0}", dayKey().slice(5)), note: tr("刷新倒计时 {0}", formatClock(secondsUntilNextDay())) });
    }
    if (els.list) els.list.innerHTML = CHALLENGES.map((spec) => cardHtml(spec)).join("");
    paintHud();
  }

  function paintShows() {
    if (!els.shows) return;
    els.shows.innerHTML = shows.map((show) => `<button class="show-chip" data-show="${show.id}"><b>${show.title}</b><span>${show.seconds} s</span></button>`).join("");
  }

  function hideResult() {
    if (els.result) els.result.hidden = true;
  }

  function showResult({ success, spec, elapsed, medal, isBest, done }) {
    if (!els.result) return;
    els.result.dataset.state = success ? "success" : "fail";
    els.resultKicker.textContent = success ? tr("挑战成功") : tr("时间到");
    els.resultTitle.textContent = spec.title;
    els.resultLine.textContent = success
      ? tr("用时 {0}{1}", formatSeconds(elapsed), medal ? tr(" · {0}牌", MEDAL_LABEL[medal]) : "")
      : tr("{0}，还差 {1} 个。", progressText(spec, done), spec.target - done);
    // 成功只在刷新自己最好成绩时喊一声；失败给一条能直接照着再来的线。
    els.resultNote.textContent = success ? tr("新纪录！") : tr("铜牌线：{0} s 内完成", spec.limit);
    els.resultNote.hidden = success ? !isBest : false;
    els.result.hidden = false;
  }

  function finish(success) {
    const spec = run.spec;
    const elapsed = run.elapsed;
    const done = progressOf(run);
    run = null;
    if (success) {
      const medal = medalFor(spec, elapsed);
      const previous = records[spec.id];
      const isBest = Boolean(previous) && elapsed < previous.best;
      if (!previous || elapsed < previous.best) {
        records[spec.id] = { best: elapsed, medal };
        writeRecords(records);
      }
      showResult({ success: true, spec, elapsed, medal, isBest, done });
      sound?.win();
      celebrate?.burst();
    } else {
      showResult({ success: false, spec, elapsed, medal: null, isBest: false, done });
      sound?.fail();
    }
    paint();
  }

  async function start(id) {
    const spec = id === daily.id ? daily : CHALLENGES.find((item) => item.id === id);
    if (!spec) return;
    const mine = ++token;
    run = { spec, elapsed: 0, goals: 0, sides: new Set(), standUps: 0, lastShown: -1 };
    lastSpecId = spec.id;
    hideResult();
    paint();
    let ready = false;
    try {
      ready = await hooks.prepare(spec);
    } catch (error) {
      console.warn(error);
    }
    // 准备期间又点了别的挑战 / 放弃了：这次起跑作废，别把旧关卡接回来。
    if (mine !== token) return;
    if (!ready) { run = null; paint(); return; }
    paintHud();
  }

  function abort() {
    token += 1;
    if (!run) return;
    run = null;
    hideResult();
    paint();
  }

  // 进球判定回调：side = +1 / -1（球的 x 方向），用来认"左右开弓"。
  // 返回 true 表示这一球正好把挑战打通了（调用方据此少放一层进球反馈）。
  function onGoal(side) {
    if (!run) return false;
    run.goals += 1;
    if (side) run.sides.add(side);
    if (progressOf(run) >= run.spec.target) { finish(true); return true; }
    paintHud();
    return false;
  }

  // 起身回调（推倒再起身）：只有"倒地 → 自己站直"才算一次，光推倒不算。
  function onStand() {
    if (!run || run.spec.kind !== "stand-ups") return false;
    run.standUps += 1;
    if (progressOf(run) >= run.spec.target) { finish(true); return true; }
    paintHud();
    return false;
  }

  // 每个物理步推进一次：dt 是仿真时间（秒）。
  function tick(dt) {
    if (!run || !(dt > 0)) return;
    run.elapsed += dt;
    if (run.elapsed >= run.spec.limit) { finish(false); return; }
    const shown = Math.floor(run.elapsed * 10);
    if (shown !== run.lastShown) { run.lastShown = shown; paintTimer(); }
  }

  els.hudAbort?.addEventListener("click", () => abort());
  // 跨零点后旧的每日挑战 id 已经不在题库里：重试落到今天的每日挑战上。
  els.retry?.addEventListener("click", () => {
    const known = lastSpecId && (lastSpecId === daily.id || CHALLENGES.some((item) => item.id === lastSpecId));
    start(known ? lastSpecId : daily.id);
  });
  els.close?.addEventListener("click", hideResult);

  // 挑战卡与表演芯片都走事件委托：列表每次重绘都不用重新挂监听。
  document.addEventListener("click", (event) => {
    const go = event.target.closest?.("[data-challenge-go]");
    if (go && !go.disabled) { start(go.dataset.challengeGo); return; }
    const show = event.target.closest?.("[data-show]");
    if (show) hooks.playShow?.(show.dataset.show);
  });

  // 跨零点：换题、换纪录键，重绘一次。
  window.setInterval(() => {
    const next = dailyChallenge();
    if (next.id !== daily.id) { daily = next; paint(); return; }
    const node = els.daily?.querySelector("[data-challenge-countdown]");
    if (node) node.textContent = tr("刷新倒计时 {0}", formatClock(secondsUntilNextDay()));
  }, 1000);

  paint();
  paintShows();

  return {
    start,
    abort,
    tick,
    onGoal,
    onStand,
    get running() { return Boolean(run); },
    get activeId() { return run?.spec.id ?? null; },
    paint,
  };
}
