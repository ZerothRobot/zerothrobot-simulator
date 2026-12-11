// 反馈类 UI 原语：引擎状态胶囊、提示条、启动屏进度、切换加载条。
// 纯展示组件——只写 DOM，不持有任何仿真状态；调用方传入 $ 查询函数即可。


import { tr } from "../i18n.js";

const formatBytes = (bytes) => (bytes >= 1024 * 1024
  ? `${(bytes / 1024 / 1024).toFixed(1)} MiB`
  : `${Math.max(1, Math.round(bytes / 1024))} KiB`);

// 阶段区间：每个阶段占进度条上的一段。切换阶段只把条推到该段的下限，不重置、不回退。
// （以前是"每个文件各自 0→100%"+"换阶段就重置成 35% 不确定态"，条会反复回跳。）
const BOOT_RANGES = { engine: [0, 8], assets: [8, 72], build: [72, 90], policy: [90, 99], done: [100, 100] };
const SWITCH_RANGES = { download: [0, 75], build: [75, 92], apply: [92, 99], done: [100, 100] };

// 多个下载按 key 聚合，显示口径统一为"真正过网的字节数"。
// 静态服务器给 .gz 带 Content-Encoding: gzip 时浏览器已透明解压，流里走的是解压后字节，
// 这时按 loaded / rawTotal 折算回压缩字节；不这样做，loaded（解压后）会和 content-length
// （压缩后）打架，显示出自相矛盾的 "X / Y"。
const transferLoaded = (entry) => {
  if (!entry.decoded || !entry.rawTotal) return entry.loaded || 0;
  return (entry.loaded || 0) * (entry.transferTotal / entry.rawTotal);
};

const aggregate = (entries) => {
  const known = entries.filter((entry) => entry.transferTotal > 0);
  const loadedBytes = entries.reduce((sum, entry) => sum + transferLoaded(entry), 0);
  const knownTotal = known.reduce((sum, entry) => sum + entry.transferTotal, 0);
  if (entries.length && known.length === entries.length) {
    return { exact: true, loadedBytes, totalBytes: knownTotal };
  }
  // 有条目没有总量（清单里没有、响应头也没有）：按已知条目里最大的那个估算并封顶 99%，
  // 条不会因为一个条目缺总量就整条退回不确定态；这种时候只给百分比，不给字节数。
  const estimate = known.length ? Math.max(...known.map((entry) => entry.transferTotal)) : 1048576;
  const totalBytes = knownTotal + (entries.length - known.length) * estimate;
  return { exact: false, loadedBytes, totalBytes };
};

// 条本身按"当前阶段自己那部分下载"推进：阶段切换时上一阶段的条目已经下完，
// 若按全局比例算，条会在换阶段的瞬间跳到新阶段上限（实测 8% → 72%）。
const scopedRatio = (entries) => {
  const known = entries.filter((entry) => entry.transferTotal > 0);
  if (!known.length) return null;
  const total = known.reduce((sum, entry) => sum + entry.transferTotal, 0);
  const loaded = known.reduce((sum, entry) => sum + transferLoaded(entry), 0);
  const ratio = Math.min(1, loaded / total);
  // 还有条目量不出来：封顶 99%，别让条声称这个阶段已经干完。
  return known.length === entries.length ? ratio : Math.min(.99, ratio);
};

const createTracker = ({ $, barId, percentId, ranges, initial }) => {
  const state = { phase: initial, shown: 0, downloads: new Map(), timer: 0, painted: -1 };
  const range = () => ranges[state.phase] ?? ranges[initial];

  const paint = (force = false) => {
    const bar = $(barId);
    if (!bar) return;
    const all = [...state.downloads.values()];
    const { exact, loadedBytes, totalBytes } = aggregate(all); // 读数：整包真实传输字节
    // 条：每个阶段窗口按自己的条目推进，条 = 各窗口已完成份额之和。
    // 引擎与机器人资源并行下载时两个窗口同时走，条不会因为"当前阶段只有一个"而卡住；
    // 串行时与旧口径一致（上一窗口已满 + 当前窗口按比例）。
    let measured = 0;
    for (const [phase, [from, to]] of Object.entries(ranges)) {
      if (phase === "done") continue;
      const ratio = scopedRatio(all.filter((entry) => entry.phase === phase));
      if (ratio !== null) measured += (to - from) * ratio;
    }
    const scoped = all.filter((entry) => entry.phase === state.phase);
    const ratio = scopedRatio(scoped);
    if (measured > state.shown) state.shown = measured; // 只许前进
    if (force || Math.abs(state.shown - state.painted) >= .05) {
      state.painted = state.shown;
      bar.classList.remove("indeterminate");
      // 没有可测进度的阶段（编译 / 构建）用流光表示"在干活"，条本身继续缓慢爬升。
      bar.classList.toggle("working", ratio === null && state.phase !== "done");
      bar.style.width = `${state.shown.toFixed(2)}%`;
      bar.parentElement.setAttribute("aria-valuenow", String(Math.round(state.shown)));
    }
    // 读数每次都刷：新文件登记会让总量变大，条不回退，但 "X / Y" 必须跟着变，
    // 否则显示的还是旧总量（早期版本就是这里让读数和实际对不上）。
    const percent = $(percentId);
    if (!percent) return;
    const pct = `${Math.round(state.shown)}%`;
    const text = exact && all.length
      ? `${pct} · ${formatBytes(loadedBytes)} / ${formatBytes(totalBytes)}`
      : pct;
    if (percent.textContent !== text) percent.textContent = text;
  };

  // 没有下载数据的阶段：条缓慢顶到该段上限，不会卡死也不会回退。
  // 当前阶段有可测条目时不爬——条要跟着真实比例走，不能抢在下载前面。
  const creep = () => {
    const scoped = [...state.downloads.values()].filter((entry) => entry.phase === state.phase);
    if (scopedRatio(scoped) !== null) { paint(); return; }
    const [from, to] = range();
    const ceiling = Math.max(from, to - .6);
    if (state.shown < ceiling) state.shown = Math.min(ceiling, state.shown + Math.max(.1, (ceiling - state.shown) * .05));
    paint();
  };
  const stopTimer = () => { if (state.timer) { window.clearInterval(state.timer); state.timer = 0; } };
  const ensureTimer = () => { if (!state.timer) state.timer = window.setInterval(creep, 120); };

  return {
    begin(phase = initial) {
      stopTimer();
      state.phase = phase;
      state.shown = 0;
      state.downloads = new Map();
      state.painted = -1;
      ensureTimer();
      paint(true);
    },
    phase(key) {
      if (ranges[key]) state.phase = key;
      ensureTimer();
      paint(true);
    },
    track(key, progress, phase) {
      const previous = state.downloads.get(key);
      state.downloads.set(key, {
        loaded: progress?.loaded ?? previous?.loaded ?? 0,
        // 总量取"清单预登记"与"响应头"里较大的那个：清单过期也不会把条算爆。
        transferTotal: Math.max(previous?.transferTotal ?? 0, progress?.total ?? 0),
        rawTotal: Math.max(previous?.rawTotal ?? 0, progress?.raw ?? 0),
        decoded: Boolean(progress?.decoded) || Boolean(previous?.decoded),
        // 条按阶段推进：条目算在调用方指定的那个阶段头上（并行下载时资源条目算"资源"窗口），
        // 没指定就算在登记时的当前阶段，换阶段不会把它带进新阶段。
        phase: previous?.phase ?? phase ?? state.phase,
      });
      paint();
    },
    finish() {
      stopTimer();
      state.phase = "done";
      state.shown = 100;
      paint(true);
    },
    stop: stopTimer,
  };
};

export function createFeedback({ $ }) {
  const boot = createTracker({ $, barId: "bootProgress", percentId: "bootPercent", ranges: BOOT_RANGES, initial: "engine" });
  const selection = createTracker({ $, barId: "selectionLoaderProgress", percentId: "selectionLoaderPercent", ranges: SWITCH_RANGES, initial: "download" });
  let noticeTimer = 0;

  function setStatus(text, kind = "") {
    const pill = $("engineState");
    pill.textContent = text;
    pill.className = `pill ${kind}`;
  }

  function setNotice(text, error = false) {
    if (error) console.warn(text);
    const toast = $("toast");
    if (!toast) return;
    toast.textContent = text;
    toast.classList.toggle("error", error);
    toast.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => { toast.hidden = true; }, error ? 4000 : 3200);
  }

  // phase：engine / assets / build / policy / done，决定这条进度条当前占哪一段。
  function setBootStage(text, phase) {
    const stage = $("bootStage");
    if (stage.textContent !== text) stage.textContent = text;
    if (phase === "done") boot.finish();
    else boot.phase(phase);
  }

  function updateBootDownload(key, progress, phase) {
    boot.track(key, progress, phase);
  }

  function showSelectionProgress(title) {
    $("selectionLoaderTitle").textContent = title;
    $("selectionLoaderStage").textContent = tr("正在准备资源");
    $("selectionLoader").hidden = false;
    selection.begin("download");
  }

  // phase：download / build / apply；不传就只改文案，不动进度段。
  function setSelectionProgressStage(text, phase) {
    const stage = $("selectionLoaderStage");
    if (stage.textContent !== text) stage.textContent = text;
    if (phase) selection.phase(phase);
  }

  function updateSelectionDownload(key, progress) {
    selection.track(key, progress);
  }

  function finishSelectionProgress() {
    selection.finish();
    $("selectionLoaderStage").textContent = tr("切换完成");
    window.setTimeout(() => { $("selectionLoader").hidden = true; }, 350);
  }

  function hideSelectionProgress() {
    selection.stop();
    $("selectionLoader").hidden = true;
  }

  return {
    setStatus,
    setNotice,
    setBootStage,
    updateBootDownload,
    showSelectionProgress,
    setSelectionProgressStage,
    updateSelectionDownload,
    finishSelectionProgress,
    hideSelectionProgress,
  };
}
