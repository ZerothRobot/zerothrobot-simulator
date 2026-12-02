# 机器人生态社区与在线体验调研（2026-11 修订版 v2）

> 调研时间：2026-11-18　｜　证据窗口：2026-11-07 ～ 11-18
> 标注：**【实测】**＝本机命令或代码直读；**【文档】**＝仓库/官方文档原文；**【事实】**＝页面或接口证据；**【推断】**＝由前两者推导；**【未知】**＝未取得证据。
> 本文只做描述、分类与客观评价，不含实施建议。

---

## 0. 摘要

1. **国内 19 个样本里，浏览器内跑真物理的只有 5 站**（BE UNLIMITED、1000 Frames AI、BotLab、rabo、RobotsWiki）；其中 BE UNLIMITED 的底层创作/训练工具 **`jumper` 是 Apache-2.0 开源**（3,209★，仓库内含 `runtime/web/controller.wasm`），其余 4 站未公开运行时。**开源且浏览器内跑真实物理的完整实现至少有 5 个**：microduck-simulator（Apache-2.0）、jumper、mjswan（Apache-2.0）、MuJoCo Live、LeggedStudio/sim2sim（AGPL-3.0-only）。【实测 + 事实】
2. **三家头部厂商（智元、宇树、众擎）均未把物理放进浏览器**：智元用帧序列回放（LinkCraft）与容器化仿真（Genie Sim），宇树用 Three.js 预览，众擎用 Docker 本地仿真。【事实】
3. **策略交付格式与开放层一一对应**：`.so` vtable（RoboCraft）↔ 闭源 runtime；TorchScript（智元）↔ 自研 OS；ONNX+manifest（UnitPort / 本工作区三工程）↔ 开源栈；工程 zip（StackForce）↔ 用户自装 Isaac。【实测 + 推断】
4. **三个内部浏览器工程的首屏传输量差 4 倍**：`roborigo-web` 10.77 MB（场景可见前 5.74 MB）、`microduck-simulator` 12.30 MB（gzip）、`LeggedStudio/sim2sim` 41.91 MB（未压缩，69.6% 是 16 个 OBJ）。【实测】
5. **渲染与物理解耦是可测的**：`roborigo-web` 在软件 GL 下渲染只有 8.4 fps，仿真实时因子仍为 1.000，每 20 ms 策略拍占用 CPU 1.00 ms（脚本 0.33 ms）。【实测】
6. **三者均未使用 WebGPU EP，物理与推理全在主线程**；仅 `LeggedStudio` 实际下发 COOP/COEP（为 pthread WASM 准备），另外两者主动避开多线程。【实测】

---

## 1. 口径与方法

### 1.1 与 v1 的差异

| 维度 | v1 | v2 |
|---|---|---|
| 国内生态 | 按"五类形态"列举，平台数字多未核实 | 19 家逐个给形态/技术栈/开放层/在线体验/策略格式，附接口面与账号体系统计 |
| 在线体验 | 只做站点横比，缺实现细节 | 三个内部工程按 **UI 框架 / 状态管理 / 渲染循环 / 物理步进耦合** 四层拆解，加双引擎、资源管线、启动编排、输入、联网、平台约束六节 |
| 海外 | 仅列形态 | 训练栈分层、LeRobot v3 格式、Menagerie 分级、WASM 构建、ORT EP 矩阵、Spaces 三形态约束 |
| 量化 | 约 10 项 | 首屏字节（逐项计量）、策略体积、代码行、测试数、压缩率、渲染 fps 与仿真比、缓存头实测 |
| 错误修正 | — | 智元 Genie 与宇树 UniStore 的官方口径冲突已按实测重写；`34_moss` 归属已更正 |

### 1.2 已知偏差

- 国内站点资料来自 2026-11-07～11-17 的页面/接口快照，站点改版会使其过期。
- 三个内部工程中，`LeggedStudio/sim2sim` 的版本号与 ORT 版本未能从代码确定（WASM 10,125,422 B，含 pthread 代码）。
- `roborigo-web` 没有公开部署，其线上缓存头无法实测，仅以同源对照（GitHub Pages）说明。

---

## 2. 国内生态：19 个样本的架构与功能

### 2.1 平台矩阵

| 平台 | 形态 | 技术栈证据 | 开放层 | 浏览器内物理 | 策略格式 |
|---|---|---|---|---|---|
| 智元 Link-U OS | OS + 16 个 GitHub 仓 | AimRT + iceoryx + ros2_control + Bazel(rules_ros2) | 全栈开源（多为 NOASSERTION） | 无 | TorchScript JIT |
| 智元 LinkCraft | Web SaaS | React SPA + three.js r181 + 火山 TOS + SSE | 闭源，广场免登可下 | 无（帧回放 + 三轨时间轴） | `.pkl` / `.onnx` / `.json` 帧序列 |
| 智元 Genie Studio | 私有生产线 | ThinkPHP + jQuery（宣传页），`/app/` 403 | Genie Sim 开源（MPL-2.0） | 无（容器 + WebSocket） | 容器镜像策略服务 |
| 智元 AIMA | 门户 + 文档 | Nuxt×2 + `@nuxt/content` v3 | 文档开放，控制台锁 | 无 | — |
| 宇树 UniStore | Web + App | Nuxt 3 纯 SPA（`data-ssr="false"`）+ Three.js | 闭源 | 无（3D 预览） | 应用包（镜像构建） |
| 宇树 UniFolM | 内容社区 | React 18 canary + Vite 单 chunk 3.77 MB | 闭源 | 无 | — |
| OpenLoong | 社区 + 基金会 | Next.js RSC + Kong 3.7 + Java | 全栈开源 | 无（云端镜像评测） | 提交镜像 + 评测制品 |
| 众擎 EngineAI open | 仓库合集 | URDF/MuJoCo 描述 + Docker + ROS 2 + Native SDK + Isaac Lab | 全开源（7 项） | 无（本地 Docker） | Isaac Lab 训练工程 |
| BE UNLIMITED | UGC 平台 | Next.js 16.3.5 + three r186 + mujoco-wasm/native + ORT Web | 创作工具开源，平台闭源 | **是**（单人 WASM，房间 native） | `.app`/`.skin`/`.map` + 107 ONNX / 77 RKNN |
| 1000 Frames AI | 云训练 + 浏览器验证 | 原生 JS（无框架）+ FastAPI + Cookie Session | 闭源 | **是**（MuJoCo WASM 8.6 MB + ORT 42 MB） | ONNX（Go2 MoE-CTS 5.0 MB） |
| StackForce | Web 向导 | Next.js RSC + React 19 + r3f + urdf-loader | 闭源 | 否（本地 MuJoCo 桥 `:48765`） | 工程 zip（`*_env_cfg.py`） |
| UnitPort | 桌面 IDE | PyQt6 + 25 类节点图 + SB3/MuJoCo + IsaacLab/PhysX | Studio Apache-2.0（1,546 文件） | 否（本机） | ONNX + `manifest.yaml` |
| RoboCraft | 商业 SaaS | Next.js 16.1.1 + Spring Boot + EMQX mTLS | 仅 SDK 套件 | 无（3D 编排） | `.so` vtable（2 kHz） |
| Enkeebot / BotWorld | 资产平台 + 4 工具 | React + Vite + three/r3f | 资产开放，工具闭源 | BotLab：浏览器节点图→ONNX | URDF/MJCF/USD（724/211/115） |
| AIMAN.World | 产业数据库 | TanStack Start + Cloudflare + Redis | 数据四端共用（含 MCP） | 否 | — |
| StackAnyway | AI 硬件设计 | Next.js + Vite SPA + Supabase/PostgREST | 闭源 | 否 | 无策略，输出 BOM |
| rabo | 浏览器 sim2real | 浏览器内 ROS 2 环境 + 沙箱 | 社区版免费 | **是**（赛事预选赛全程） | 应用模板 |
| RobotsWiki | 教学 + 3D | Three.js + ONNX + Worker | 免登录 | **是**（Go2 实时 RL，首屏 5–10 MB） | ONNX |
| （对照）GitHub Pages 托管的 mjswan | 开源 demo | MuJoCo WASM + ONNX + Three.js | Apache-2.0 | **是** | ONNX |

### 2.2 技术与功能统计

| 维度 | 分布 | 说明 |
|---|---|---|
| ROS 2 相关 | **5 家** | 智元（ros2_control + Bazel rules_ros2）、众擎、UnitPort（cyclonedds 硬依赖）、Genie Sim（geniesim_ros）、rabo（浏览器内 ROS 2） |
| 浏览器内真物理 | 国内 **5 站**；开源实现 **≥5 个** | 国内：BE UNLIMITED（底层 jumper 开源）、1000 Frames、BotLab、rabo、RobotsWiki；开源：详见 §2.5 |
| ONNX 作为交付物 | **6 家** | UnitPort、BE UNLIMITED、1000 Frames、BotLab、LinkCraft（产物字段）、RobotsWiki |
| 独占交付格式 | `.so` vtable 1、TorchScript 1、工程 zip 1、应用包 2 | 与开放层强相关 |
| 训练框架 | Isaac Gym P4 1 家（智元，Py 3.8）｜Isaac Lab 4 家｜MJLab 2 家｜SB3+MuJoCo 1 家 | 代差清晰 |
| 前端框架 | Next.js 5、Nuxt 4、React+Vite 2、原生 JS 1、WordPress 2、手写 SSG 1、PyQt6 1 | — |
| 接口面 | OpenLoong 213（23 组）、RoboCraft 112（11 组）、LinkCraft 106、UniStore 92、UniFolM 72、AIMAN 39 个 MCP 工具、RoboGuidebook 0 | — |
| 账号体系 | 实名+审核 1、OAuth 委派 2、手机短信 2、免登录 3 | — |

### 2.3 三个可核对的规模数字

- **LeRobot 生态**：HF Hub 上带 `lerobot` 标签的数据集 81,881 个（400 样本普查中 57% 不足 10 episode，过滤后可用 38%）。
- **宇树 UniStore**：70 个应用全免费、总下载 18,969、机型仅 G1（Edu/Edu+），自由度 100% 为 29；官方 2026-05 口径"已适配 G1/H1/B2/Go2"与 2026-11 实测冲突，按实测记录。
- **智元 LinkCraft**：广场 2,709 件作品（官方账号 74 件），`/api/v1/public/work?id=` 免登返回 `pklFileUrl/onnxFileUrl/jsonFileUrl` 直链。

### 2.4 一处归属更正

`34_moss` 实测为**地瓜机器人 `@rdk-moss/agent`**（MIT，v0.36.0，含 RDK 真机工具），与众擎无关；众擎的开放平台应记 `engineai.com.cn/open`。【实测】

### 2.5 浏览器内真实物理的开源实现清单

| 实现 | 许可 | 物理 / 推理 | 可核证据 |
|---|---|---|---|
| **microduck-simulator** | Apache-2.0 | MuJoCo WASM 3.11 + ORT Web 1.27（`numThreads=1`） | 公开 HF Space 仓库 `huggingface.co/spaces/pollen-robotics/microduck-simulator`；本地仓库提交 `ad9d41a chore: license the app under Apache 2.0`【实测】 |
| **jumper**（BE UNLIMITED 底层工具） | Apache-2.0（3,209★） | 训练基于 mjlab + rsl_rl + MuJoCo Warp；仓库含 `runtime/web/controller.js` + `controller.wasm` | `KingKongRobotics/jumper`，1,151 文件【事实】 |
| **mjswan** | Apache-2.0（366★） | MuJoCo WASM + ONNX + Three.js，静态站 | `ttktjmt/mjswan`【事实】 |
| **MuJoCo Live** | Apache-2.0 | Menagerie 模型 + MuJoCo WASM | 属 `google-deepmind/mujoco` 仓库【文档】 |
| **LeggedStudio `web/sim2sim`** | AGPL-3.0-only | MuJoCo WASM（含 pthread）+ ORT Web 1.23.2 | 本地 `web/sim2sim/app.js`；服务端下发 COOP/COEP【实测】 |
| （对照）roborigo-web | **无 LICENSE 文件** | MuJoCo WASM 3.16 + ORT Web 1.30 | 仓库检出无许可声明，不计为开源【实测】 |
| （对照）Open Duck Mini Viewer | Apache-2.0（77★） | **无物理**（脚本步态） | `mertcookimg/Open_Duck_Mini_Viewer`【事实】 |

**仍然成立的判断**：1000 Frames AI、BotLab、rabo、RobotsWiki 四站的运行时未公开源代码。


---

## 3. 海外生态：三层结构与量化

| 层 | 代表 | Star（2026-11-18） | 最新版本 | 许可 |
|---|---|---:|---|---|
| 数据与策略运行时 | huggingface/lerobot | 28,948 | 0.7.0（2026-11-05） | Apache-2.0 |
| 训练框架 | isaac-sim/IsaacLab | 8,673 | 3.0.0（2026-10-19） | NOASSERTION |
| 训练框架（轻量） | mujocolab/mjlab | 3,425 | 1.6.1（2026-11-15） | Apache-2.0 |
| 训练环境集 | mujoco_playground | 2,317 | 1.0.1（2026-11-09） | Apache-2.0 |
| 引擎 | google-deepmind/mujoco | 18,256 | 4.0.1（2026-11-11） | Apache-2.0 |
| 模型库 | mujoco_menagerie | 4,381 | 2026.11.3 | 逐模型独立 |
| 厂商训练仓 | unitree_rl_gym / unitree_rl_mjlab | 3,677 / 730 | 无 PyPI | BSD-3 / Apache-2.0 |

**两条与在线体验直接相关的事实**：

1. **LeRobot v0.7.0 主仓没有第一方 ONNX 导出脚本**（全文件树检索仅 `examples/flux3/export_base.py`）。ONNX 只出现在 Unitree G1 的 SONIC 解码器与 envhub 依赖中——不能写成"LeRobot 有 ONNX 导出路径"。【文档】
2. **`qiayuanl/legged_control2` 主仓 API 返回 404**，官方文档明示为专有二进制分发（Hybrid Robotics），其实现细节无法从源码核对。【文档】

---

## 4. 在线体验：三个内部工程的实现对照

### 4.1 形态定位

| 工程 | 在线形态 | 物理 | 入口 | UI 框架 |
|---|---|---|---|---|
| **roborigo-web**（RB） | 多机型可交互仿真页（虚拟摇杆、地形编辑、策略切换） | MuJoCo WASM 3.16 | `/simulator/` 或 Space 根 | 无（静态 HTML + 原生 DOM） |
| **microduck-simulator**（MD） | 单机型街机式 demo（标题菜单 → BIOS 控制台 → 游戏） | MuJoCo WASM 3.11 | Space 根（Docker + nginx） | React 19 + MUI 9 + r3f 9 |
| **LeggedStudio/sim2sim**（S2S） | 桌面工作台内的仿真页 | MuJoCo WASM（含 pthread，10.13 MB） | 本地 `127.0.0.1:8765/web/sim2sim` | 无（原生 DOM） |
| RC_WheelLeg | 无在线体验 | — | — | — |

### 4.2 架构形态：四层拆解

| 维度 | RB | MD | S2S |
|---|---|---|---|
| 仿真核心 | `src/simulator/main.js`，1,000 行，工厂 + 模块级 `let` | `src/game/game.js`，2,337 行，**框架无关** | `app.js`，7,756 行，全局 `sim`/`view`/`CONFIG` |
| 状态管理 | 模块级变量 15 个 + `getContext()` 回调 | zustand `subscribeWithSelector` + `gameApi` | 模块级全局对象 |
| 渲染循环 | `requestAnimationFrame` **只画** | rAF 由 r3f 持有，`useFrame` 调 `gameApi.frame(dt)` | rAF 内累加器推进 |
| 物理步进 | `setTimeout` 固定步长调度器，**与 rAF 解耦** | 独立 `async while` + `setTimeout` 节流 | 同一 rAF 内 `while(accumulator>=dt)`，上限 10 步 |

**关键差异**：RB 的渲染可以掉到 8.4 fps 而仿真仍保持 1.000× 实时（软件 GL 实测：6 秒窗口 `simSeconds=6.000`、`wallSeconds=6.002`，rAF 中位间隔 119.5 ms、p95 220.7 ms），因为 `fixed-step-loop.js` 用单调时钟 + 整数步号排队，rAF 只消费最新快照。S2S 把推理放在 rAF 内 `await`，因此加了单帧步数上限与异常吞掉，避免一次推理超时拖死 rAF。

### 4.3 双引擎协作

| 项 | RB | MD | S2S |
|---|---|---|---|
| MuJoCo WASM | 3.16.0（raw 10,751,588 B） | 3.11.0（raw 10,117,577 B） | 未知（10,125,422 B） |
| 模型实例化 | `MjModel.from_xml_string(xml, vfs)` + `MjVFS.addBuffer` | 同左（MJCF 先被 JS 程序化改写） | `FS.mount(MEMFS)` + `MjModel.loadFromXML` |
| ORT 版本 | 1.30（`onnxruntime-web/wasm` 入口） | 1.27 | 1.23.2-local-2（vendored） |
| EP / 线程 | `["wasm"]`，未显式设线程数 | `["wasm"]`，`numThreads=1` | `["wasm"]`，`numThreads=1`、`proxy=false` |
| 步长 | origo 5 ms×4；bridge/m1 2 ms×10 → 50 Hz | 5 ms×4 → 50 Hz | 2 ms×10 → 50 Hz |
| 会话生命周期 | 按策略 key 缓存；切换时并行取"机器人包 + 策略字节" | 启动即并发建 7 个会话，rollers 变体再懒加载 2 个 | 一条串行队列包装所有 `session.run`（并发会抛 "Session already started"） |

**时间预算实测（RB，origo AMP，观测 360 维 / 动作 21 维）**：20 ms 策略周期下，`TaskDuration` 增量 0.30 s / 6 s，折算每拍 1.00 ms；`ScriptDuration` 0.10 s，每拍 0.33 ms——即 4 个物理步 + 1 次 MLP 推理占用预算约 5%。MD 与 S2S 无同类埋点，拍耗时【未知】。

### 4.4 资源管线

| 项 | RB | MD | S2S |
|---|---|---|---|
| 网格形态 | 打包 `meshes.bin`（OMSH：顶点表 + uint16/32 索引，丢法线） | 单 GLB 复用：从 GLB 几何内存重建二进制 STL 灌 VFS | 逐文件 OBJ（16 个，29,167,832 B） |
| 物理网格裁剪 | 剔除 `contype=0 && conaffinity=0` 的视觉 geom | 删 `class="visual"` geom 与未引用 `<mesh>` | 无裁剪 |
| 压缩 | 构建期 `gzip -9` + 浏览器 `DecompressionStream` | Docker 构建期 `gzip -9 -k` + nginx `gzip_static on` | 无预压缩 |
| 首屏字节 | **10,767,850**（场景可见前 5,743,883） | **12,301,122**（gzip） | **41,910,364**（未压缩） |
| 缓存头 | 【未知】未公开部署 | **无 `Cache-Control`**，仅 `ETag`/`Last-Modified` | 写死 `no-cache` |

**首屏构成（RB，逐项计量）**：JS 941,548 + CSS 24,595 + 字体 8,704 + 图标 2,421 + 文档 17,465 = 994,733；`mujoco.wasm.gz` 2,663,537；`origo.xml` 27,361；`meshes.bin.gz` 2,058,252 → 场景可见前 5,743,883 B；随后后台 `ort-wasm..wasm.gz` 3,687,460 + mjs 24,681 + `origo-amp.onnx.gz` 1,311,826 → 合计 10,767,850 B。

**压缩率实测**：mujoco wasm 10,117,577→2,475,496（−75.5%）、ort wasm 13,479,978→3,428,042（−74.6%）、GLB 1,279,444→810,818（−36.6%）、MJCF 33,332→5,117（−84.7%）、ONNX 793,705→735,227（−7.4%，已量化权重收益天然低）。

**打包收益**：STL 顶点复用 6~8×，法线可丢弃；本机 origo `meshes.bin` 5,412,160 B / gz 2,057,952 B，逐件 STL 合计约 20 MB 量级。

### 4.5 启动编排

| 项 | RB | MD | S2S |
|---|---|---|---|
| 阶段数 | 6（初始化→取 MuJoCo→加载机器人→构建模型/网格→场景就绪→后台策略） | 9 行 POST（7 个阶段线 + 2 条注记） | 6 个编号（①②④⑤⑥，**缺 ③**） |
| 进度来源 | `Content-Length` 逐文件累加 | 无字节进度，`LOADING POLICIES [n/7]` | 固定锚点 0.12/0.28/0.62/0.86/1.0 |
| 失败兜底 | `showFatalError()` 重写 boot 屏 + 重载按钮 | `bootHalt()` 打印错误明细并冻结 `SYSTEM HALTED` | `isWasmOom()` 分类 → 错误文本；策略失败降级为 pose-hold |
| 实测耗时 | 生产构建：场景可见 3.52 s、就绪 4.14 s（localhost，`no-store`） | 【未知】未本机构建 | 【未知】依赖后端 |

**RB 的耗时分布反直觉**：本地每项资源取回 6~26 ms，第 90→2,980 ms 的 2.9 s 全是 941 KB 主包解析 + Three.js 场景构建 + 软件 GL 初始化；WASM 实例化仅 112 ms、机器人包与网格解析 104 ms——**瓶颈不在网络**。

**MD 的 BIOS 是"不阻塞的回放器"**：真实加载只往 `bootLog` 写里程碑，控制台在用户首次进入后按 POST 节奏打印；加载已完成则快放，未完成则显示真实 pending 行。

### 4.6 交互与输入

| 项 | RB | MD | S2S |
|---|---|---|---|
| 键盘 | W/S 前后、A/D 横移、Q/E 转向 | `e.code` 物理键位 W/S/A/D + 动作键 C/G/M/R/Q/E/F/Space | W/S/A/D + C 面板、R 重置、Space 暂停 |
| 手柄 | 每策略拍 `pollGamepad()`，`standard` 映射，死区 0.14 | 独立 `GamepadSource` + 震动/触觉通道 | 未见 `navigator.getGamepads`【推断：无支持】 |
| 触屏 | 双虚拟摇杆 + `setPointerCapture` | `TouchSource` + 覆盖层 | 单摇杆（半径 = 31% 宽） |
| 相机 | OrbitControls + 每帧平移跟随 | OrbitControls + 追尾相机 + 右摇杆轨道 | OrbitControls + `updateFollowCamera` |
| 扰动 | 拖拽机器人施加冲量 | 鼠标抓取按 `mjv_applyPerturbForce` 同式弹簧阻尼 | 拖拽施力 + 轨迹线 |

### 4.7 联网能力（仅 MD）

| 项 | 实测 |
|---|---|
| 信令 | Trystero over Nostr，7 个显式 relay（注释记录默认池"3 个失效、1 个拒收临时事件、1 个限速"故改硬编码） |
| 广播频率 | `SEND_HZ = 15`；**README 写 10 Hz，与代码不一致** |
| 载荷 | `p`[7] qpos、`j`[14]、`w` 下颌、`v` 皮肤、`l` 运动学变体、可选 `b`[7] 球位姿，全部 `round(x*1000)/1000` |
| 渲染上限 | `MAX_GHOSTS = 3`，超出的 peer 保持连接但不实例化 |
| 缓冲 | 40 帧，插值延迟下限 150 ms、上限 2,000 ms，按到达节奏自适应 |
| 降级 | 信令失败返回 noop；异常载荷丢弃；5 s 无包回收；后台标签页用 Blob URL 内联 Worker 绕开主线程节流 |

### 4.8 平台约束

| 项 | RB | MD | S2S |
|---|---|---|---|
| COOP/COEP | 无 | 无（`numThreads=1` 规避） | **有**（`same-origin` + `require-corp` + `CORP`） |
| SharedArrayBuffer | 不依赖 | 不依赖 | 头已备好，但未配线程池/worker URL，实际仍单线程【推断】 |
| WebGPU EP | 未用 | 未用（默认入口会多出 26 MB jsep wasm，故换 wasm-only） | 未用 |
| Worker 化 | 无（物理/推理均主线程） | 仅幽灵广播定时器 | 无 |
| 移动端 | 粗指针自动全屏 + `dpr≤2` + ≤890 px 面板互斥 | `dpr=[1,2]` + 触控覆盖层 | 移动摇杆 + 面板折叠 |

**托管头能力（实测/文档）**

| 托管 | COOP/COEP | Cache-Control |
|---|---|---|
| HF Docker Space（MD 现役） | 可自建 nginx 下发 | 实测**无**，仅 `ETag`/`Last-Modified`，`gzip_static` 生效 |
| HF static Space | 仅 `custom_headers` 白名单（COOP/COEP/CORP，键名须小写）【文档】 | 不可控 |
| GitHub Pages | 不支持自定义头 | `max-age=600`（实测） |
| Cloudflare Pages / Vercel / Netlify | 可下发 | 可配置 |
| FastAPI StaticFiles（S2S） | 应用层可加 | 写死 `no-cache` |

### 4.9 三个工程的可量化对照

| 指标 | RB | MD | S2S |
|---|---|---|---|
| 物理 | MuJoCo 3.16 WASM | MuJoCo 3.11 WASM | MuJoCo WASM（版本未知） |
| 推理 | ORT-Web 1.30 | ORT-Web 1.27 | ORT-Web 1.23.2 |
| 观测 / 动作 | 360/21、750+5700 goal/21、235/18、690+520/21 | 61/14 | 45/12（按契约可变） |
| 策略体积 | `origo-amp.onnx` 1,407,985 B（gz 1,311,526） | 7 × 793.7 KB（gz 735,227），另 2 个懒加载 | 5,186,135 B |
| 首屏字节 | 10,767,850 | 12,301,122（gz） | 41,910,364 |
| 仿真代码行 | 2,977（22 文件）／全站 3,912 | 10,776（39 文件，核心 7,640） | 13,635（26 文件，`app.js` 7,756） |
| 测试 | **85（16 文件）** | **8（1 文件）** | **51（19 文件）** |

---

## 5. 外部在线案例（5 个）

| 案例 | 技术形态 | 客观特征 |
|---|---|---|
| [mjswan](https://ttktjmt.github.io/mjswan/) | MuJoCo WASM + ONNX + Three.js，静态站，Apache-2.0 | 悬浮控制面板、可对物体施力、WebXR |
| [FIBER Playground](https://fiberaa.github.io/playground/) | 真实人形策略（完整 542 MB / actor 135 MB），内置 INT8 学生模型 | 分级加载、显式标注"桌面 Chrome + WebGPU"、可导出 run report |
| [MuJoCo Live](https://live.mujoco.org/) | URL 指定 Menagerie 模型，可拖放本地 MJCF | 模型即链接，零安装 |
| [Open Duck Mini Viewer](https://mertcookimg.github.io/Open_Duck_Mini_Viewer/) | 无物理的脚本步态 | 虚拟摇杆 + 动作库 + 关节滑条 + sparkline + E-stop |
| [Perceptive BFM Demo](https://acodedog.github.io/perceptive-bfm/demo.html) | 策略跑在 ORT WASM | 跌倒自动恢复、键位表、SharedArrayBuffer 要求弹窗 |

**共性事实**：上述案例都把"能不能跑"的前置条件显式写在页面上（浏览器要求、显存、模型体积、帧率），而不是留白屏。

---

## 6. 形态分类与客观评价

### 6.1 五类形态

| 类别 | 定义 | 代表 | 可量化特征 |
|---|---|---|---|
| A 产品级 | 完整游戏化外壳与内容 | MD、BE UNLIMITED | 有音效/多人/手柄；MD 测试 8 例、单机型 |
| B 工具级 | 以仿真/调参为目的 | RB、S2S、1000 Frames | 多机型、参数面板、地形编辑；RB 85 例测试、3 机型 |
| C 单例 demo | 单一策略或动作演示 | mjswan、MuJoCo Live、Perceptive BFM | 加载即看，功能面窄 |
| D 赛事/教学 | 为比赛或课程服务 | rabo、RobotsWiki | 门槛低、约束强 |
| E 无在线体验 | 仅文档/视频/桌面 | RC_WheelLeg、pipeline | — |

### 6.2 客观权衡（以指标陈述，不构成倾向）

| 选择 | 带来的可测后果 |
|---|---|
| 物理与渲染解耦（RB） | 软件 GL 下渲染 8.4 fps，仿真仍 1.000×；代价是需自建固定步长调度器与失效机制 |
| 渲染由框架持有（MD，r3f） | 组件边界清晰、HUD/菜单开发快；核心仍命令式，React 只占 61 行 |
| 推理放进 rAF（S2S） | 实现最短；代价是必须加单帧步数上限，否则推理超时拖死渲染 |
| 单线程 ORT | 无需 COOP/COEP，静态托管即可跑；代价是放弃多线程加速（第三方实测 6318→2133 ms） |
| 物理网格裁剪（RB） | 传输降 50~60%、质量惯量不变；代价是 MJCF 需在运行时重写 |
| 网格打包（RB） | 首屏少 18 MB 量级；代价是构建期工具与运行时格式强耦合 |
| 预压缩 gzip -9（MD） | wasm −75%、MJCF −85%；代价是需 nginx 或 `DecompressionStream` 支持 |
| 多机位跟随 + 地形编辑（RB） | 功能面宽；代价是 `terrain-editor.js` 存在未导入导出函数的缺陷（见 7.1） |

### 6.3 生态层面的两条分野

1. **开放层与物理位置没有固定对应**：把物理放在本机或容器的多为开源栈（UnitPort、StackForce、众擎、Link-U OS）；浏览器侧则**既有闭源 SaaS**（1000 Frames AI、BotLab、rabo、RobotsWiki），**也有开源实现**（microduck-simulator、jumper、mjswan、MuJoCo Live、LeggedStudio/sim2sim）。【事实】
2. **交付格式与开放层一一对应**：`.so` vtable ↔ 闭源 runtime、TorchScript ↔ 自研 OS、ONNX+manifest ↔ 开源栈、应用包 ↔ 消费级商店。

---

## 7. 已核实的缺陷与不一致（客观记录）

| # | 位置 | 事实 |
|---|---|---|
| 1 | `roborigo-web/src/simulator/terrain-editor.js` | 只 `import { vector }`，但第 41/120/145/213/225 行调用 `elementBoxes`/`newTerrainElement`/`normalizeTerrainElement`（均由 `terrain-model.js` 导出），运行即 `ReferenceError`；20 个测试文件未覆盖该模块【实测】 |
| 2 | `microduck-simulator` | README 称幽灵广播 10 Hz，代码 `SEND_HZ = 15`【实测】 |
| 3 | `microduck-simulator` | `vite.config.js` 注释仍称 WASM 走 CDN，实际已改为 `?url` 打包进 `bundle/`【实测】 |
| 4 | `roborigo-web` README | 第 67/70 行指向 `docs/`，实际已迁至 `dev/design/`【实测】 |
| 5 | `roborigo-web` 文档 | `src/docs/en/` 7 篇 vs `zh/` 19 篇，构建时英文页复用中文正文【实测】 |
| 6 | 宇树 UniStore | 官方"适配 G1/H1/B2/Go2"与实测"仅 G1、70 应用、DOF 全 29"冲突【事实】 |

---

## 8. 数据缺口

| # | 未测项 | 原因 |
|---|---|---|
| 1 | MD 首访实测耗时 | 本机无 `node_modules`，未构建 |
| 2 | S2S 首屏实际耗时与 ORT 版本 | 依赖后端与 vendored 构建 |
| 3 | RB 线上缓存头 | 无公开部署 |
| 4 | MD/S2S 策略拍 CPU 占用 | 无同类性能埋点 |
| 5 | rabo 是否自研物理引擎 | 仅"内置动力学仿真"表述 |
| 6 | 海外 Space 的实际首屏 | 未逐个实测，仅有字节统计 |

---

## 9. 来源

**内部工程（本机实测）**：`roborigo-web`、`roborigo-pipeline`、`LeggedStudio`（含 `web/sim2sim`）、`RC_WheelLeg`、`microduck-simulator` 源码与产物；CDP 无头 Chrome 计量（`--headless=new --enable-unsafe-swiftshader`）；`curl` 逐项 `size_download` 与响应头抓取。

**国内站点（本地快照，相对 `web_re/`）**：`16_openloong`（213 API / 23 组）、`17_enkeebot`（2,242 资产）、`18_gtrob`、`19_primebot`、`20_roboparty_lab`、`21_beunlimited`（`controller.toml`、包清单）、`22_aiman`（39 MCP 工具）、`23_aixzd`、`24_roboguidebook`、`25_robocraft`（112 端点）、`26_unitport`、`27_stackforce`、`28_1000framesai`、`29_unifolm_forum`、`30_agibot_open`、`31_agibot_genie`、`32_agibot_linkcraft`、`33_unitree_unistore`、`34_moss`；汇总 `CN-COMMUNITY-ECO-2026-11.md`、`web_re/_cross/*`、`web_re/_lenses/_BASELINE.md`。

**外部（访问 2026-11-18）**
- 引擎与栈：https://github.com/google-deepmind/mujoco（`wasm/README.md`）｜https://github.com/google-deepmind/mujoco_menagerie｜https://github.com/mujocolab/mjlab｜https://github.com/google-deepmind/mujoco_playground
- LeRobot：https://github.com/huggingface/lerobot（`docs/source/lerobot-dataset-v3.mdx`、`docs/source/simulation.mdx`）
- Isaac：https://docs.nvidia.com/isaaclab/3.0/concepts/physics-backends｜https://nvidia-isaac-ros.github.io/repositories_and_packages/isaac_ros_deploy/concepts/how_it_works.html
- ORT Web：https://onnxruntime.ai/docs/get-started/with-javascript/web.html｜https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html
- Spaces：https://github.com/huggingface/hub-docs/blob/main/docs/hub/spaces-config-reference.md
- 托管头：https://developers.cloudflare.com/pages/configuration/headers/｜https://vercel.com/docs/cdn-security/cross-origin-isolation｜https://docs.netlify.com/manage/routing/headers/
- 案例：https://github.com/ttktjmt/mjswan｜https://fiberaa.github.io/playground/｜https://live.mujoco.org/｜https://github.com/mertcookimg/Open_Duck_Mini_Viewer｜https://acodedog.github.io/perceptive-bfm/demo.html
- 厂商：https://engineai.com.cn/open/open-source｜https://github.com/Link-U-OS/Link-U-OS｜https://github.com/AgibotTech/genie_sim
