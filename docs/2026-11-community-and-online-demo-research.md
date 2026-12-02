# 机器人生态社区与在线体验调研（2026-11）

> 调研时间：2026-11-18　｜　范围：5 个内部工程 + 19 份国内站点资料 + 海外生态
> 标注：**【实测】**＝本次命令/代码确认；**【事实】**＝页面、接口或公开数据支撑；**【推断】**＝基于事实的判断；**【未知】**＝未测得。
> **本文只做描述、分类与客观评价，不含实施建议。**

---

## 0. 摘要

1. **国内真正在浏览器内跑物理仿真的只有 5 处**：BE UNLIMITED、1000framesai、BotLab、rabo 赛事、RobotsWiki 教学。智元、宇树、众擎三家的物理都在容器/桌面/私有云，浏览器做预览与编排。【事实】
2. **海外形态已收敛为三类**：静态 Space（纯前端 + WASM）、Gradio 可视化 Space、Docker 后端队列。与浏览器内策略仿真同构的是第一类。【事实】
3. **同类工程已有成熟参照**：`pollen-robotics` 的 `microduck-simulator`（MuJoCo WASM 3.11 + ORT Web 1.27，61 维观测 → 14 动作，50 Hz，9 个策略共 6.81 MB，`?boot=1` 诚实加载器 + `SYSTEM HALTED` 错误屏，WebRTC 多人幽灵）。【实测】
4. **"资产被下载、资料库无人问津"再次被验证**：LeRobot 81,881 个数据集仅 38% 可用；StackAnyway 复制 1,011 次 > 点赞 520 次；enkeebot 96,804 次下载 vs robotstar 全站 1 次收藏（既有基线）。【事实】
5. **内部五个工程的在线体验定位各不相同**：web 是"可交互的多机型仿真"、LeggedStudio 是"桌面/本地服务形态的工作台（内嵌浏览器仿真）"、microduck 是"单机型街机式 demo"、RC_WheelLeg **无在线体验**、pipeline 是"本地工作台"。【实测】

---

## 1. 口径与两处前提修正

### 1.1 与既有文档的关系

| 文档 | 内容 | 本文关系 |
|---|---|---|
| `web_re/_lenses/*`（8 篇） | 22 个国内站点的定位与商业判断 | 直接引用硬数据，不重复论证 |
| `web_re/_cross/robot-vendor-ecosystem.md` | 宇树 vs 智元生态策略 | 引用并补 2026-11 动态 |
| `web_re/_cross/rl-platforms-comparison.md` | 五平台策略格式 | 其结论归入另一份《配置、训练与部署工作流》报告 |
| `roborigo-web-research.md` | 在线体验技术选型细节 | 技术章节已并入本文 §4、§5 |

### 1.2 两处前提修正

**修正一：`34_moss` 不是"众擎 MOSS"。** 该目录实测是**地瓜机器人 `@rdk-moss/agent`**（`github.com/D-Robotics/moss`，MIT，v0.36.0，含 13 个 RDK 真机 SSH 工具）。众擎的开放平台应按 `engineai.com.cn/open` 记录：URDF + MuJoCo 双描述、Docker 仿真、ROS 2、Native SDK、Isaac Lab、BVH/SMPL-X 重定向。【事实】

**修正二：UniStore 机型覆盖存在官方与实测冲突。** 官方 2026-05 称"已适配 G1/H1/B2/Go2"，2026-11 页面实测为**仅 G1（Edu/Edu+）、70 个应用、自由度 100% 为 29**。本文按实测记录并保留冲突。【事实】

---

## 2. 生态阵型

### 2.1 国内五类

| 形态 | 代表 | 硬数据 | 客观特征 |
|---|---|---|---|
| 基金会型 | OpenLoong | 349 作品 / 213 个 API；全站 35,009 浏览、72 条评论 | 权威与赛事分发渠道，非问答社区 |
| 厂商平台矩阵 | 智元（LinkCraft / LinkSoul / Genie / Link-U OS） | LinkCraft 广场 2,709 件作品、`/api/v1/public/work?id=` 免登录返回 pkl/onnx 直链；Link-U OS 16 仓开源；强制实名 + 满 18 岁 + 审核 1–5 日 | 开源基础设施，抬高"建"的门槛 |
| 厂商应用商店 | 宇树（unifolm / unistore） | 1,180 篇文章（单人 473 篇 ≈40%）；70 个应用全免费、总下载 18,969；仅 G1 | 做内容，降低"用"的门槛；Web 只打包不落地 |
| 消费级 UGC | BE UNLIMITED（Jumper，22 DoF） | 100 作品（skin 62 / map 24 / app 14）、38 创作者、包 1,200.6 MB、563 次部署、9 赞 5 收藏 | 唯一形成"硬件+商店+创作+工具链"闭环 |
| 赛事/教学驱动 | rabo（浏览器内预选赛）、RobotsWiki | RobotsWiki 首屏 5–10 MB 分级加载 | 用比赛与课程压低"第一次动手"成本 |

补充样本：BotWorld（2,242 资产）、众擎 open、RoboParty（2026-10 发 RP1，81 个组织仓库）、GTROB、启元（2026-09 上线开发者社区）。

### 2.2 海外三类

| 形态 | 代表 | 硬数据 | 价值闭环 |
|---|---|---|---|
| 开源项目社区 | LeRobot、ROS/ROS 2、MuJoCo Menagerie | LeRobot ≈2.87 万 star（v0.7.0，2026-11-05）、Discord ≈2 万人；ROSCon UK 2026 到场 240 人 / 42 家公司；Menagerie 68 机型其中 9 个提供 MJX | 版本发布 + 问题复现 |
| 数据集与模型社区 | Hugging Face Hub | 带 `LeRobot` 标签数据集 81,881 个；400 样本普查中 57% 不足 10 episode，过滤后可用 38%；3 份学术大数据集占可用 episode 的 95% | Hub 即分发面 |
| 媒体与论坛 | r/robotics、IEEE Spectrum Robotics、The Robot Report | r/robotics ≈34.5 万成员、r/ros ≈3.6 万 | 决定"谁被当成生态默认项" |

### 2.3 一句话读法

**国内在做"阵地"，海外在做"标准"。** 国内竞争点是内容体量、赛事与商城闭环；海外竞争点是格式与可复现性（数据集 schema、模型卡、Space 形态）。【推断】

---

## 3. 在线体验横评（核心）

### 3.1 内部五个工程的在线体验定位

| 工程 | 在线体验形态 | 是否有浏览器内物理 | 入口 | 代码量 |
|---|---|---|---|---|
| **roborigo-web** | 多机型可交互仿真页（虚拟摇杆、地形编辑、策略监测） | ✅ MuJoCo WASM 3.16 | `/simulator/` 与 Space 根路径 | JS 6,130 行 |
| **microduck-simulator** | 单机型街机式 demo（标题菜单 → BIOS 控制台 → 游戏） | ✅ MuJoCo WASM 3.11 | Space 根（Docker + nginx） | 仅 `game.js` 2,239 行 + 组件约 4,000 行 |
| **LeggedStudio** | 桌面/本地服务形态；（内嵌）浏览器仿真页 | ✅ 服务端 MuJoCo 3.11 + 浏览器 MuJoCo WASM(pthread) 9.66 MB | Electron 壳或 `127.0.0.1:8765` | Py 149,173 行 + JS 31,833 行 |
| **roborigo-pipeline** | 本地工作台（3D 查看器 + 训练曲线 + 交付页） | ❌ | `127.0.0.1:7861` | Py 6,830 行 + 自有 JS ~3,300 行 |
| **RC_WheelLeg** | 无在线体验（文档 + 视频） | ❌ | — | Py 46,909 行（自有）+ C++ 9,341 行 |

### 3.2 技术形态横向对照（全部【实测】）

| 维度 | roborigo-web | microduck-simulator | LeggedStudio |
|---|---|---|---|
| 物理 | MuJoCo WASM **3.16** | MuJoCo WASM **3.11** | 服务端 MuJoCo **3.11** + 浏览器 WASM(pthread) |
| 物理/控制频率 | 500 / 50 Hz（每步 10×2 ms） | 50 Hz 策略（同族实现） | 500 / 50 Hz（`simulationDt 0.002`、`decimation 10`） |
| 推理 | ORT Web **1.30**（wasm EP，单线程） | ORT Web **1.27**（`wasm` EP） | ORT Web + 服务端 `onnxruntime>=1.17` |
| 观测 → 动作 | Mini3 **690→21**；Origo SM **750→21**；M1-EDU **235→18** | **61→14**（陀螺、投影重力、14 关节位速、上一步动作、13 维指令） | zex-w **57→16** |
| 策略数量 / 体积 | 4 个 / 37.5 MB（int8 后 18.5 MB；单文件 6.6–6.76 MB） | **9 个 / 6.81 MB**（每个 0.76 MB） | 103 条索引（56 可解析）/ 18 份 onnx |
| 机型数 | 3 | 2 个变体（legs / rollers） | **8** |
| 加载策略 | 双阶段：先 MuJoCo 出场景，ORT+策略后台 | 变体按需 lazy-load，首次切换后双份常驻 | 桌面壳按需启动后端 |
| 失败路径 | 状态栏文案 + 致命错误屏 | **`?boot=1` → BIOS 控制台实时进度；失败锁 `SYSTEM HALTED` 并显示错误详情** | — |
| 多人 | 无 | **WebRTC 幽灵**（Trystero，Nostr 中继信令，10 Hz 姿态，最多 3 个） | 无 |
| 输入 | 虚拟摇杆 + 键盘 + 手柄 | 键盘 + 手柄（映射对齐真机运行时）+ 触屏 | Web 面板 + CLI |
| 音频 | 无 | **82 个 `.wav`**（`audio.js` 535 行，含音板） | 无 |
| 托管 | HF static Space | **HF docker Space（nginx-unprivileged:8080）+ 构建期 `gzip -9` 九类资源 + `gzip_static on`** | 本地/桌面 |
| 许可 | 未检出 | Apache-2.0 | **AGPL-3.0-only** |

### 3.3 外部同类案例（5 个）

| 案例 | 技术形态 | 客观特征 |
|---|---|---|
| **[mjswan](https://ttktjmt.github.io/mjswan/)** | MuJoCo WASM + ONNX + Three.js，静态站，Apache-2.0 | 悬浮控制面板、可对物体施力、手机/WebXR |
| **[FIBER Playground](https://fiberaa.github.io/playground/)** | 真实人形策略在浏览器跑（完整 planner 542 MB / actor 135 MB），内置 INT8 学生模型 | 分级加载；显式标注"桌面 Chrome + WebGPU"；提供 Save run report |
| **[MuJoCo Live](https://live.mujoco.org/)** | URL 指定 Menagerie 模型，可拖放本地 MJCF | 模型即链接，零安装 |
| **[Open Duck Mini Viewer](https://mertcookimg.github.io/Open_Duck_Mini_Viewer/)** | 无物理的脚本步态 | 虚拟摇杆 + 动作库 + 按身体分组的关节滑条 + sparkline + 红色 E-stop + 窄屏堆叠 |
| **[Perceptive BFM Demo](https://acodedog.github.io/perceptive-bfm/demo.html)** | 策略跑在 ORT WASM | 跌倒自动恢复、键位表、桌面/SharedArrayBuffer 要求弹窗 |
| **1000framesai**（国内） | MuJoCo WASM + onnxruntime-web + Three.js 全在浏览器 | 13 算法 / 11 机型；ONNX 与 URDF/DAE 可下载；GPU 按秒计费且价目公开 |

**共性事实**：上述案例都把"能不能跑"的前置条件显式写在页面上（浏览器要求、显存、模型体积、帧率），而不是留白屏。【事实 + 推断】

---

## 4. 形态分类

| 类别 | 定义 | 代表 | 客观特征 |
|---|---|---|---|
| **A 产品级** | 有完整游戏化外壳与内容 | microduck、BE UNLIMITED | 标题菜单、音效、多人、手柄、彩蛋；代码重心在体验层 |
| **B 工具级** | 以仿真/调参为目的 | roborigo-web、LeggedStudio、1000framesai | 参数面板、监测曲线、地形编辑、多机型；代码重心在仿真与配置 |
| **C 单例 demo** | 单一策略/单一动作展示 | mjswan、MuJoCo Live、Perceptive BFM、Open Duck Viewer | 一个模型或一个任务，加载即看，功能面窄 |
| **D 赛事/教学** | 为比赛或课程服务 | rabo、RobotsWiki | 门槛低、约束强、有评分或课程结构 |
| **E 无在线体验** | 仅文档/视频/桌面 | RC_WheelLeg、roborigo-pipeline | — |

**分布事实**：国内 19 份站点资料中，A 类 1 个（BE UNLIMITED）、B 类 1 个（1000framesai）、D 类 2 个；其余为内容/工具/媒体型站点。【事实】

---

## 5. 技术约束（决定在线体验上限的硬条件）

| 约束 | 事实 | 影响面 |
|---|---|---|
| ORT 多线程前置 | 需 `crossOriginIsolated`，即同时带 `COOP: same-origin` + `COEP: require-corp`；不满足自动退回单线程（第三方实测 6318 ms → 2133 ms） | 推理延迟 |
| iframe 限制 | HF Space 默认在 huggingface.co iframe 中展示，父页不发隔离头 → 子页无法隔离；`Document-Isolation-Policy`（Chrome 137+）HF 无法设置 | 多线程不可用 |
| 无 SAB 的退路 | 隔离拿不到就没有 `SharedArrayBuffer`，但 Worker 间可用 `postMessage` 传状态快照 | 主线程阻塞可缓解、多线程不可得 |
| 托管缓存能力 | GitHub Pages 无自定义头；HF 仅支持 COEP/COOP/CORP 且 `Cache-Control` 不可控（本项目实测仅 `ETag`）；Cloudflare Pages / Vercel / Netlify 可设头 + 缓存 + 压缩 | 回访体验 |
| 预压缩 | microduck 在构建期对 9 类资源做 `gzip -9` 并由 nginx `gzip_static on` 直出；本项目用 `.gz` + 浏览器 `DecompressionStream` 手动解压 | 首访体积 |
| 资产体积 | 本项目 Space 32.92 MB（26 文件）；microduck `public/` 17.86 MB（160 文件，policies 6.81 + robot 6.66 + assets 4.39） | 首访时长 |

---

## 6. 可量化对照

| 指标 | roborigo-web | microduck | LeggedStudio | RC_WheelLeg |
|---|---|---|---|---|
| 首访传输（实测/可算） | 10.25 MB（4 Mbps 下场景 12.9 s、全就绪 24.5 s） | `public/` 17.86 MB，按需加载变体 | 桌面形态，无网络首访 | — |
| 策略总体积 | 18.5 MB（int8）/ 37.5 MB（fp32） | **6.81 MB** | 18 份 onnx（未统计总量） | 24.9 MB（9 onnx + 3 pt + 2 engine） |
| 单策略体积 | 6.6–6.76 MB（int8） | **0.76 MB** | — | 0.76 MB（`model_6800.onnx`） |
| 观测维度 | 235 / 690 / 750 | **61** | 57 | 53 |
| 机型数 | 3 | 2 变体 | 8 | 1 |
| 代码量 | JS 6,130 行 | `game.js` 2,239 + 组件约 4,000 行 | Py 149,173 + JS 31,833 | Py 46,909 + C++ 9,341 |
| 测试 | 85 用例全绿（20 文件） | **1 个测试文件**（`keyboard-layout.test.js`） | 210 文件 / 2,008 用例（pytest 不可用） | 5 文件（7 项通过） |
| 多人 | 无 | **有**（WebRTC，3 幽灵上限） | 无 | 无 |
| 音效 | 无 | **82 个 wav** | 无 | 无 |
| 失败可见性 | 状态栏 + 致命错误屏 | **BIOS 控制台 + `SYSTEM HALTED`** | — | — |

---

## 7. 数据缺口

| # | 未测项 | 说明 |
|---|---|---|
| 1 | microduck 的首访实测耗时 | 未在本机起服务测量（无 `node_modules`，需 `npm ci` + 构建） |
| 2 | microduck 的 dist 体积 | 同上；`public/` 17.86 MB 不等于 dist 产物 |
| 3 | roborigo-web 移动端真机表现 | 仅 headless Chrome + swiftshader |
| 4 | LeggedStudio 浏览器仿真的实际首屏 | 需启动后端 + 桌面壳，本机未跑 |
| 5 | rabo 是否内置真实物理引擎 | 未取到技术栈证据 |
| 6 | Isaac/Omniverse 社区活跃度 | 仅取到论坛量级，未结构化 |

---

## 8. 来源

**内部工程（本次实测）**：`roborigo-web`、`roborigo-pipeline`、`LeggedStudio`、`RC_WheelLeg`、`microduck-simulator` 的源码与配置。

**国内站点资料**：`web_re/16_openloong`、`17_enkeebot`、`18_gtrob`、`19_primebot`、`20_roboparty_lab`、`21_beunlimited`、`22_aiman`、`23_aixzd`、`24_roboguidebook`、`25_robocraft`、`26_unitport`、`27_stackforce`、`28_1000framesai`、`29_unifolm_forum`、`30_agibot_open`、`31_agibot_genie`、`32_agibot_linkcraft`、`33_unitree_unistore`、`34_moss`；汇总见 `CN-COMMUNITY-ECO-2026-11.md`、`web_re/_cross/intl-community-ecosystem.md`、`web_re/_lenses/_BASELINE.md`。

**外部**（访问日期 2026-11-18）
- microduck 上游：https://github.com/pollen-robotics/microduck ｜ https://github.com/pollen-robotics/microduck_rl
- LeRobot：https://github.com/huggingface/lerobot（v3.0 数据格式见 `docs/source/lerobot-dataset-v3.mdx`）
- HF Spaces 机器人分区：https://huggingface.co/spaces?filter=robotics
- 静态 Space 样例：https://huggingface.co/spaces/pollen-robotics/marionette-js
- mjswan：https://github.com/ttktjmt/mjswan
- FIBER：https://fiberaa.github.io/playground/
- MuJoCo Live：https://live.mujoco.org/
- Open Duck Viewer：https://github.com/mertcookimg/Open_Duck_Mini_Viewer
- Perceptive BFM：https://acodedog.github.io/perceptive-bfm/demo.html
- MuJoCo WASM：https://github.com/google-deepmind/mujoco/tree/main/wasm
- MuJoCo Menagerie：https://github.com/google-deepmind/mujoco_menagerie
- ORT Web 环境标志：https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html
- 跨源隔离指南：https://web.dev/articles/cross-origin-isolation-guide
- Cloudflare Pages headers：https://developers.cloudflare.com/pages/configuration/headers/
