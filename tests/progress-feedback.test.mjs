// 进度条口径回归：只前进、显示的是真正过网的字节、透明解压的响应不会让 X / Y 自相矛盾。
import test from "node:test";
import assert from "node:assert/strict";

// feedback.js 只写 DOM，这里给一个最小的 DOM 替身。
const makeDom = () => {
  const nodes = new Map();
  const $ = (id) => {
    if (!nodes.has(id)) {
      const classes = new Set();
      nodes.set(id, {
        id,
        textContent: "",
        hidden: false,
        style: {},
        classList: {
          add: (name) => classes.add(name),
          remove: (name) => classes.delete(name),
          toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
          contains: (name) => classes.has(name),
        },
        parentElement: { setAttribute: () => {} },
      });
    }
    return nodes.get(id);
  };
  return { $, nodes };
};

globalThis.window = { setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0 };

const { createFeedback } = await import("../src/simulator/ui/feedback.js");

const MiB = 1024 * 1024;

test("启动进度按传输字节显示，透明解压的响应不会让 X / Y 打架", () => {
  const dom = makeDom();
  const { setBootStage, updateBootDownload } = createFeedback({ $: dom.$ });
  setBootStage("$ 正在获取 MuJoCo 物理引擎", "engine");
  // 预登记：传输 2 MiB、解压后 8 MiB（静态服务器带 Content-Encoding: gzip 时浏览器已解压）。
  updateBootDownload("wasm", { loaded: 0, total: 2 * MiB, raw: 8 * MiB });
  // 流里走了解压后的一半：按比例折回传输口径就是 1 MiB。
  updateBootDownload("wasm", { loaded: 4 * MiB, total: null, raw: 0, decoded: true });
  assert.equal(dom.$("bootPercent").textContent, "4% · 1.0 MiB / 2.0 MiB");
  // 再登记一个没有压缩的条目：总量跟着变大，但条不回退。
  updateBootDownload("meshes", { loaded: 0, total: 4 * MiB, raw: 4 * MiB });
  assert.equal(dom.$("bootPercent").textContent, "4% · 1.0 MiB / 6.0 MiB");
});

test("进度条只前进，切换阶段不回退", () => {
  const dom = makeDom();
  const { setBootStage, updateBootDownload } = createFeedback({ $: dom.$ });
  const width = () => Number.parseFloat(dom.$("bootProgress").style.width || "0");
  setBootStage("$ 引擎", "engine");
  updateBootDownload("wasm", { loaded: 0, total: 2 * MiB, raw: 2 * MiB });
  updateBootDownload("wasm", { loaded: 2 * MiB, total: 2 * MiB, raw: 2 * MiB });
  const afterEngine = width();
  setBootStage("$ 资源", "assets");
  updateBootDownload("meshes", { loaded: 0, total: 4 * MiB, raw: 4 * MiB });
  const afterSwitch = width();
  assert.ok(afterSwitch >= afterEngine, `换阶段后回退了：${afterEngine} → ${afterSwitch}`);
  setBootStage("$ 构建", "build");
  assert.ok(width() >= afterSwitch, "进入构建阶段后回退了");
  setBootStage("[完成] 场景已就绪", "done");
  assert.equal(width(), 100);
  // 收尾时读数保留已下载的字节对，方便核对"到底下了多少"。
  assert.equal(dom.$("bootPercent").textContent, "100% · 2.0 MiB / 6.0 MiB");
});

test("换阶段不会因为上一阶段已下完就跳到新阶段上限", () => {
  const dom = makeDom();
  const { setBootStage, updateBootDownload } = createFeedback({ $: dom.$ });
  const width = () => Number.parseFloat(dom.$("bootProgress").style.width || "0");
  setBootStage("$ 引擎", "engine");
  updateBootDownload("wasm", { loaded: 0, total: 2 * MiB, raw: 2 * MiB });
  updateBootDownload("wasm", { loaded: 2 * MiB, total: 2 * MiB, raw: 2 * MiB });
  const engineEnd = width();
  // 引擎阶段已下完，但资源阶段的大件一个字节都还没开始：条不能因此跳到 72%。
  setBootStage("$ 资源", "assets");
  updateBootDownload("meshes", { loaded: 0, total: 8 * MiB, raw: 8 * MiB });
  assert.ok(width() <= engineEnd + .5, `换阶段后跳了：${engineEnd} → ${width()}`);
  // 资源阶段自己下完，才推到该段上限。
  updateBootDownload("meshes", { loaded: 8 * MiB, total: 8 * MiB, raw: 8 * MiB });
  assert.equal(width(), 72);
});

test("并行下载时两个阶段窗口同时推进，条不回退也不跳", () => {
  const dom = makeDom();
  const { setBootStage, updateBootDownload } = createFeedback({ $: dom.$ });
  const width = () => Number.parseFloat(dom.$("bootProgress").style.width || "0");
  setBootStage("$ 引擎与资源", "engine");
  // 引擎与机器人资源并行：条目各自算在自己窗口头上，条 = 两窗口份额之和。
  updateBootDownload("wasm", { loaded: 1 * MiB, total: 2 * MiB, raw: 2 * MiB }, "engine");
  updateBootDownload("meshes", { loaded: 0, total: 8 * MiB, raw: 8 * MiB }, "assets");
  assert.equal(width(), 4, "引擎下一半 = 8% 窗口的一半");
  updateBootDownload("wasm", { loaded: 2 * MiB, total: 2 * MiB, raw: 2 * MiB }, "engine");
  updateBootDownload("meshes", { loaded: 4 * MiB, total: 8 * MiB, raw: 8 * MiB }, "assets");
  assert.equal(width(), 40, "引擎满 + 资源一半 = 8 + 32");
  updateBootDownload("meshes", { loaded: 8 * MiB, total: 8 * MiB, raw: 8 * MiB }, "assets");
  assert.equal(width(), 72);
  // 读数仍是整包口径：2 + 8 = 10 MiB。
  assert.equal(dom.$("bootPercent").textContent, "72% · 10.0 MiB / 10.0 MiB");
});

test("有条目拿不到总量时只给百分比，并且封顶 99%", () => {  const dom = makeDom();
  const { setBootStage, updateBootDownload } = createFeedback({ $: dom.$ });
  setBootStage("$ 资源", "assets");
  updateBootDownload("known", { loaded: 0, total: 2 * MiB, raw: 2 * MiB });
  updateBootDownload("known", { loaded: 2 * MiB, total: 2 * MiB, raw: 2 * MiB });
  updateBootDownload("unknown", { loaded: 8 * MiB, total: null, raw: 0 });
  const text = dom.$("bootPercent").textContent;
  assert.ok(!text.includes("/"), `总量未知时不该显示字节对：${text}`);
  assert.ok(Number.parseFloat(dom.$("bootProgress").style.width) < 100, "未知总量不该把条顶到 100%");
});
