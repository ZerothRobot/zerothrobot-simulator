---
title: ZerothRobot-simulator
emoji: 🤖
colorFrom: blue
colorTo: indigo
sdk: static
app_build_command: npm run build:space
app_file: dist-space/index.html
pinned: false
short_description: A browser-based simulator for the ZerothRobot
---

# Origo 官网前端

## 启动方式

在 `origo-web/` 根目录运行：

```bash
npm install
npm run dev
```

## 项目目标

`origo-web/` 提供 Origo 静态网站首页、项目文档和浏览器 Simulator，使用 Vite 构建。首页与文档页使用轻量模板渲染，Simulator 在浏览器内运行 MuJoCo WASM 与 ONNX 策略。

## 页面与模块

| 模块 | 文件 | 职责 |
|---|---|---|
| 首页入口 | `index.html` | 首页元信息、品牌资源、结构化数据与脚本入口 |
| 首页状态与交互 | `src/main.js` | 语言状态、导航、菜单、内容渐入与三维查看器生命周期 |
| 首页文案 | `src/content/home.js` | 中英文文案 |
| 首页模板 | `src/home/page.js` | 页面结构、区段与文档入口链接 |
| 首页样式 | `src/style.css` | 布局、响应式、动效与可访问性样式 |
| 文档入口 | `docs.html` | 交互式文档页元信息与脚本入口 |
| 文档数据 | `src/docs/{zh,en}/` | 按语言和分类组织的 Markdown 与 Front Matter |
| 文档加载 | `src/docs/loader.js`、`src/docs/index.js` | 路径解析、Front Matter、Markdown 渲染、排序与锚点 |
| 文档页面 | `src/docs.js`、`src/docs.css` | hash 路由、语言切换、侧栏、目录与正文样式 |
| 静态文档生成 | `scripts/prerender-docs.mjs` | 构建时为每篇文章生成可索引的 HTML |
| Simulator | `simulator/index.html`、`src/simulator/main.js`、`src/simulator/style.css` | 浏览器内机器人策略仿真、场景预设、机器人配色与监测 |
| Simulator 调度 | `src/simulator/fixed-step-loop.js` | 单调时钟、固定周期策略步进及异步任务生命周期 |
| Simulator 配置与场景 | `src/simulator/config.js`、`src/simulator/scene.js` | 机器人/策略配置、Three.js 场景与相机 |
| Simulator 资产与地形 | `src/simulator/robot-assets.js`、`src/simulator/terrain-model.js` | MJCF/网格加载、地形几何与碰撞盒生成 |
| 旧地址 | `playground/index.html` | `/playground/` 跳转到 `/simulator/` |
| 构建配置 | `vite.config.js` | 多页面入口、`BASE_URL`、manifest |
| 压缩资源 | `scripts/compress-assets.mjs` | 生成 STL 与 WASM 的 gzip 副本 |
| 构建清理 | `scripts/prune-build.mjs` | 删除运行时不再使用的原始 WASM |

## 文档系统

- 正文按语言与分类存放于 `src/docs/{zh,en}/`；中英文使用相同的分类前序号、文章前序号和 slug。
- `src/docs/index.js` 通过 `import.meta.glob` 读取 Markdown，解析逻辑位于 `src/docs/loader.js`，可在 Node 中测试。
- 文章顺序先按分类前序号、再按分类内文章前序号排列；中文文章作为导航基准。
- 二级标题使用 `## 标题 {#anchor}` 指定锚点；未指定时自动生成，重复标题会追加序号。
- 交互式文档地址为 `/docs.html?lang=zh#training`，支持 `#文章/标题` 深链；语言写入 `?lang=` 并同步到 `localStorage` 的 `origo-language`。
- 构建时为每篇文章生成 `/docs/{zh,en}/{slug}/` 静态页，包含标题、描述、canonical、hreflang、Open Graph 与 `TechArticle` 结构化数据。静态页是搜索引擎收录的入口，页面中的“交互式文档”链接返回 `/docs.html`。
- 首页在生产构建中直接链接静态文档页；开发环境链接交互式文档页。
- 新增文章无需修改加载器或页面代码；详细约定见 `dev/design/documentation-structure.md`。

## 三维与策略资产

- 首页使用 Origo MJCF `public/robot/origo/origo.xml` 与 STL 网格构建三维模型，支持拖动旋转、右键平移和命中模型后的滚轮缩放。
- 首页查看器在页面隐藏或离开视口时暂停渲染，指针命中检测按 40 ms 节流；模型数据在语言切换后复用。
- Simulator 使用独立的 MuJoCo WASM、Three.js、ONNX Runtime、按机器人分目录的 MJCF、STL 与 ONNX 策略资源，保持独立的相机与仿真状态。
- 渲染网格不逐件下载 STL：`scripts/pack-meshes.mjs` 把 MJCF 引用的网格打包成单个索引化 `meshes.bin`（OMSH v2：顶点 int16 量化 + meshopt 编码、索引逐位无损、丢法线），浏览器端用 `meshoptimizer/decoder`（7.8 KB）解码反量化后由 `flatShading` 重算面法线。交给 MuJoCo 的 MJCF 会剔除纯视觉 geom（`src/simulator/physics-xml.js`），因此物理只保留仍被碰撞 geom 引用的 STL，量化不影响物理。三款机器人网格传输体积相对原始 STL 下降 75%~82%（顶点最大误差 0.003 mm），且已验证质量与惯量完全不变；设计与数据见 `dev/design/simulator-mesh-pack-design.md`。
- M1-EDU 模型由 `scripts/prepare-m1-edu-assets.py` 从 `mini1.urdf` 转换，部署场景位于 `public/robot/m1_edu/`，速度策略及维度摘要位于 `public/policies/m1_edu/velocity/`；Bridge（Mini3 v0.3.1）使用 `public/robot/bridge/bridge.xml` 与 21 关节网格，Cuboi 策略及维度摘要位于 `public/policies/bridge/tracking/`。
- Simulator 支持先选择机器人、再选择策略；当前可运行机器人包括 M1-EDU、Bridge 与 Origo。M1-EDU 使用 18 自由度速度策略；Bridge 使用 21 自由度 Cuboi 全身动作跟踪策略，观测为 10 帧 × 69 维、参考目标为 10 帧 × 52 维；Origo 支持 AMP 行走与 SuperMimic 全身动作跟踪；SuperMimic 页面提供行走、舞蹈、跳跃、跌倒起身四段重定向样例，以实体跟踪叠加半透明参考虚影对照重定向数据。
- Bridge 策略按 `zeroth-robot-contracts` 的 Robot Policy ONNX 契约接入，契约包为 `supermimic-cuboi-mini3-seed0`（contract 1.0）。`tests/mini3-contract.test.mjs` 使用包内 golden 向量校验观测装配、重置语义与 `default_position + 0.25 × raw_action` 输出；向量由 `scripts/export-mini3-fixtures.py` 导出，约定与边界见 `dev/design/simulator-mini3-contract-adaptation.md`。
- SuperMimic 浏览器策略由 `origo-supermimic/logs/origo_main/ckpt_012000.pt` 导出；样例来自 `origo-supermimic/results/origo_traj_12000.npz`，每段包含约 12 秒、50 Hz 的根位姿和 21 关节轨迹。源仓库将 LAFAN1 数据许可标注为 CC BY-NC-ND 4.0。
- Simulator 的策略与物理计算由独立定时调度器驱动：Origo 每 20 ms 推理一次，每次执行 4 个 5 ms 物理步；截止时间按单调时钟和整数步编号计算，延迟后保留待执行步。`requestAnimationFrame` 仅负责画面显示；手柄采样与目标行走指令按策略周期更新。页面隐藏时暂停，恢复及重置时重新计时；各客户端独立运行，不提供跨端状态同步。
- Simulator 单线程加载 ONNX Runtime，不要求 cross-origin isolation 响应头；浏览器需要 WebGL、WebAssembly 与 `DecompressionStream`。

## 压缩资源

`npm run assets:compress` 为 `public/robot/<robot>/*.{STL,obj}`、`public/policies/<robot>/<task>/*.onnx` 与 MuJoCo、ONNX Runtime WASM 生成同名 `.gz` 文件：

- 网格由 `src/shared/binary.js` 下载后在浏览器内解压；`fetchBinary` 在压缩文件不可用时回退到原始文件。
- WASM 解压后通过 Blob URL 交给 MuJoCo 与 ONNX Runtime；`scripts/prune-build.mjs` 在构建后删除原始 WASM、未压缩网格包与未压缩 SuperMimic 策略，避免重复分发。
- `.gz` 文件与 `meshes.bin` 位于 `.gitignore`，由 `predev`、`prebuild` 与 `pretest` 自动生成。独立轨迹包 `public/motions/origo/tracking/origo-supermimic-samples.json.gz` 已按 50 Hz 数据打包。

## 语言与可访问性

- 语言选择保存在 `localStorage` 的 `origo-language`；文档语言也可通过 `?lang=` 指定。
- 首页与文档页提供跳过导航链接、可见焦点样式、`aria-current`、移动菜单 `inert` 状态和 Escape 关闭。
- 移动端首屏画布使用 `touch-action: pan-y`，纵向滑动用于页面滚动，横向拖动用于旋转模型。
- 文档标题和首页区段设置了 `scroll-margin-top`，避免固定头部遮挡锚点。
- 系统启用减少动态效果时，内容直接显示，旋转与过渡动画关闭。

## 命令

在 `origo-web/` 目录运行：

| 命令 | 说明 |
|---|---|
| `npm install` | 安装依赖 |
| `npm run dev` | 生成压缩资源并启动开发服务器 |
| `npm run build` | 生成压缩资源、构建完整多页面站点、清理原始 WASM 并生成静态文档 |
| `npm run build:space` | 仅构建 Simulator 及其运行资源到 `dist-space/` |
| `npm run preview` | 预览完整站点 `dist/` |
| `npm test` | 运行配置校验、生命周期、文档加载器、资源与构建产物测试 |
| `npm run test:quantization` | SuperMimic int8 与 fp32 闭环行为等价性回归（较重，独立于 `npm test`） |
| `npm run check` | 构建完整网站与 Space 产物后运行全部测试 |
| `npm run assets:compress` | 生成 STL、ONNX 与 WASM 的 gzip 副本 |

## 部署

- Hugging Face Space 使用 `app_build_command: npm run build:space`，将 `dist-space/index.html` 作为根页面；独立构建仅输出 Simulator、机器人模型、策略、动作样例、WASM、品牌资源与页面依赖。
- `npm run build` 继续在 `dist/` 生成完整网站、文档和 Simulator，GitHub 源码仓库保留全部页面及文档内容。
- Space 构建面向域名根路径。完整网站部署到子路径时使用 `BASE_URL`：

```bash
BASE_URL=/origo-web/ npm run build
```

- 生成 sitemap 的绝对地址需要设置站点源地址（不要包含部署子路径，子路径由 `BASE_URL` 提供）；未设置时仍生成静态文档，但不生成 sitemap：

```bash
SITE_URL=https://example.com BASE_URL=/origo-web/ npm run build
```

- 建议静态托管为带内容哈希的 `assets/` 设置长期缓存；`public/robot/`、`public/policies/` 与 `public/wasm/` 的文件名不含哈希，更新后应刷新缓存或使用版本目录。
- `/docs.html` 标记为 `noindex`，可索引内容由 `/docs/{lang}/{slug}/` 静态页提供。

## 测试

- `tests/docs-loader.test.mjs`：Front Matter、路径、排序、锚点去重和字段校验。
- `tests/simulator-assets.test.mjs`：Simulator、品牌与压缩资源存在性。
- `tests/space-build.test.mjs`：Space 单页产物与运行资源清单。
- `tests/simulation-lifecycle.test.mjs`：生命周期启动条件、状态同步与页面隐藏暂停。
- `tests/build-output.test.mjs`：多页面产物、静态文档、canonical/hreflang 与 WASM 分块；`dist/` 不存在时跳过。
- `tests/mesh-pack.test.mjs`、`tests/mesh-codec.test.mjs`：网格包索引无损、int16 量化精度界、pack/parse 往返与物理 MJCF 剥离。
- `tests/quantization/supermimic-quantization.test.mjs`：完整 MuJoCo 闭环对比 int8 与 fp32，断言无意外摔倒、跟踪同量级、分歧有界；经 `npm run test:quantization` 独立运行。
- `.github/workflows/web.yml` 在推送与拉取请求中执行 `npm ci`、`npm run build`、`npm run build:space` 与 `npm test`。
- `scripts/browser-check.mjs` 为手动浏览器检查脚本，使用 Chrome DevTools Protocol 验证首页、文档深链、移动端菜单与 Simulator 启动；脚本依赖本机 Chrome，不参与 `npm test`。
