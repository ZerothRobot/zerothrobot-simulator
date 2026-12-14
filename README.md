# ZerothRobot Simulator

浏览器内运行的机器人仿真器：MuJoCo 编译成 WASM 在页面里跑真实物理，ONNX Runtime Web 直接执行训练好的策略，Three.js 渲染机器人、地形与足球场。不需要后端，打开网页就能换机器人、换策略、遥控行走或按参考动作整段跟踪。

> **仓库范围**：这里只保留仿真器。官网首页、文档站与其它站点页面已由其他团队维护，本仓库不再包含。

---

## 快速开始

```bash
npm install
npm run dev          # http://127.0.0.1:5173/ （默认端口，可用 --port 指定）
```

首次运行会先跑 `assets:compress`：把 STL 打包成 `meshes.bin.gz`、把策略与动作资产压缩成 `.gz`。所以第一次 `dev` / `build` / `test` 会慢几十秒，之后命中缓存就很快。

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发服务器（HMR） |
| `npm run build` | 构建单页站点到 `dist/`，并裁剪运行时不读取的原始资源 |
| `npm run build:space` | 构建 Hugging Face Space 专用产物到 `dist-space/` |
| `npm test` | 全部测试（Node 原生 test runner） |
| `npm run check` | build + build:space + test 一套跑完 |
| `npm run test:browser` | 统一的桌面／手机、机器人外观与 Bridge 全身动作浏览器回归 |
| `npm run deploy:space` | 人工触发的 Space 发布预演；加 `-- --push` 才实际推送 |
| `npm run assets:compress` | 只重建网格包与 `.gz` 资产 |

页面入口就是仓库根目录的 `index.html`，开发与构建都是单页。

---

## 能做什么

- **三台机器人**：M1-EDU（18 自由度，默认）、Bridge（21 自由度）、Roborigo（21 自由度）
- **多种策略**：速度跟踪（速度指令）、全身动作跟踪（SuperMimic 参考动作回放与跟踪）
- **六个场景预设**：足球场、平地训练场、坡道、阶梯阵、随机方块、综合障碍（对齐训练课程 L8 的组合赛道）
- **足球场可玩**：拖动足球、踢进球门自动计分并整场复位
- **六套内置配色**：赤金 / 暖砂 / 蓝白 / 瓷白 / 曜黑 / 海蓝，缩略图随机器人变化
- **多种输入**：WASD + QE、虚拟摇杆、Xbox 手柄、双击/长按地面导航、拖动球/机器人
- **遥测**：推理耗时、控制频率、机体位置、接触点数量和姿态角曲线
- **跨平台手柄**：Windows / macOS / Linux 上的 Xbox 手柄（XInput）与常见第三方手柄，详见下节

### 策略与动作切换

- 桌面端在底部主控条选择「速度跟踪」或「全身动作跟踪」。点击当前动作名称展开动作列表，选择后自动收起。按 Esc 或点击列表外部也可收起。
- 移动端在顶部选择机型、策略和动作。足球场比分与仿真速度位于「更多」菜单。
- 桌面端左上角显示机型列表和仿真速度。足球场场景同时显示比分。

### 手柄（跨平台）

- 浏览器侧的约束：**页面加载后需要有一次手柄输入**，`navigator.getGamepads()` 才会返回设备；在此之前页面看不到手柄，属浏览器策略
- 轮询跟着渲染循环走，暂停、切走标签页、切回来都持续进行，插拔接收器后设备可被重新识别
- 识别不依赖 `mapping === "standard"`：空映射的接收器、第三方 XInput 封装、index 重新编号、只有两个轴的设备都能接上
- 摇杆轴位按设备推断：`mapping` 为 standard 时用 `0/1/2`；DirectInput 风格（轴 2 静止贴 −1）认为扳机占了轴 2，右摇杆取轴 3；macOS Safari 常见的空映射 4 轴设备仍用 `0/1/2`。可用 `?gamepad=standard|directinput` 或 `window.simulatorGamepadLayout` 覆盖
- 掉线有 1.2 s 宽限，接收器休眠造成的短暂空档不会立刻把指令清零
- 排查用：控制台执行 `simulatorGamepadInfo()`（所有构建可用）或 `__simulatorDebug.gamepadInfo()`（仅开发），输出设备 id、mapping、轴值、推断出的轴位、平台签名与轮询计数

---

## 技术要点

### 物理与控制回路

- MuJoCo 在运行时由 MJCF 编译（`physics-xml.js` 先把只用于渲染的 mesh geom 剥掉，物理侧不读 STL）
- 策略周期 50 Hz，每个策略步由 10 个 2 ms 物理子步组成（Roborigo 旧策略是 4 个子步）
- 关节驱动是力矩 PD：`τ = kp·(defaultPose + action·actionScale − q) − kd·dq`，逐关节按 `effort` 截断
- 部署工况按对方文档复现：IMU 20 ms 延迟（1 拍）、电机 8 ms 延迟（4 个物理子步），Bridge 踝关节另有 25 N·m 力矩上限
- 页面隐藏时暂停物理与推理（省 CPU/GPU），回到页面自动继续；渲染循环与手柄轮询不受暂停影响

### 策略与量化

| 策略 | 机器人 | 观测 | 模型 |
|---|---|---|---|
| 速度跟踪 | Roborigo / Bridge / M1-EDU | 各自的速度指令拼帧 | fp32 小模型（1–2 MB） |
| 全身动作跟踪 | Roborigo | 10 帧观测 + 10 帧未来目标 | SuperMimic int8（8.0 MB，fp32 31.7 MB） |
| 全身动作跟踪（四动作） | Bridge | `obs_hist[1,690]` + 5 路参考张量 | int8 动态量化（8.2 MB，fp32 30.8 MB） |

四动作模型（蒙古舞 / 霹雳舞 / 后空翻 / 团身后空翻）实测 int8 与 fp32 的闭环差异：倾角峰值差 ≤ 1.3°，落地高度一致，推理快约 1.7 倍；模型层误差 rms 0.009–0.013 rad、峰值 0.068–0.143 rad。量化脚本用 `per_channel=True`，关掉会退化到 rms 0.025 / 峰值 0.29 rad。

### 足球场景

- 场地 5 × 3.75 m，标线用 4:3 贴图（不受拉伸影响），围挡只挡球、机器人可穿过
- 球门按小场足球比例：门内 1.08 × 0.75 m、进深 0.35 m、柱半径 0.0089 m；形制是标准式（前立柱 + 横梁 + 斜撑到后底 + 地面侧梁 + 后底梁，顶部斜网 + 两侧三角网）
- 球：r 0.06 m、0.16 kg、`friction 0.6 0.01 0.01`、`solref 0.02 1`（MuJoCo 默认 `condim=3`，只吃滑动摩擦）
- 交互：按住球拖动可换位置；球心越过端线且低于横梁即得分，比分 +1 并整场复位；`FOOTBALL.ballRollResist` 可开滚动阻力（0 = 关，实测 1.0 时 2 m/s 滚 1.41 m 停）

### 外观系统

六套配色仅对 Roborigo 开放，由规则表驱动（`appearance-rules.js`）：按零件分组上色、图案贴片、缩略图管线（`appearance-paint.js`），构建 Space 时只带被引用的预览图。M1-EDU 与 Bridge 不显示皮肤入口，分别使用 `product-appearance.js` 中固定的石墨黑与亮银灰商品材质；Bridge 的黑色面罩、视觉灯和鞋底灯带使用零件级规则着色，不修改物理网格。

---

## 代码结构

```
index.html                 单页入口（HTML 骨架 + HUD/底栏结构）
src/
  simulator/
    main.js                引导装配：加载资产、建模型、渲染循环、事件、调试钩子
    config.js              机器人 / 策略 / 动作 / 外观目录（唯一配置源头）
    policy-runtime.js      观测拼装、动作下发、PD、时延与踝力矩限幅
    policy-selection.js    按机器人过滤可见策略
    physics-xml.js         MJCF 生成：剥视觉 geom、写地形与足球碰撞
    terrain-model.js       场地参数与碰撞体（含足球场尺寸常量）
    robot-assets.js        机器人网格与场景编译
    mesh-pack.js           OMSH v2 网格包读写（int16 + meshopt）
    supermimic.js          参考动作跟踪（观测/目标拼装）
    bridge-walk.js         Bridge 速度跟踪策略
    bridge-motion.js       Bridge 四动作：动作解析、四元数归一化、参考窗口
    bridge.js / m1-edu.js  各自机器人的默认姿态与增益
    scene.js               Three.js 场景、光照、阴影、画质档位
    appearance-*.js        Roborigo 配色规则与缩略图绘制
    product-appearance.js  M1-EDU / Bridge 固定商品配色与 PBR 档位
    user-controls.js       键盘 / 摇杆 / 手柄 / 拖拽
    gamepad.js             手柄选择、摇杆轴位推断、设备名与平台签名
    walk-target.js         双击导航落点
    camera-follow.js       相机跟随
    physics-lens.js        接触力、质心与半透明物理透镜（支持明暗主题）
    telemetry.js           遥测曲线与读数
    onboarding.js          首次引导（6 步）
    quality.js             画质分档
    fixed-step-loop.js     固定步长循环
    simulation-lifecycle.js 启停、页面可见性暂停、复位
    errors.js              错误与提示
  shared/                  资产缓存、二进制取回、MJCF 工具、本地存储
public/                    机器人网格、策略、动作、贴图、字体、品牌图
scripts/                   资产打包、量化、产物整理、账号侧导出工具
tests/                     Node 原生测试
```

`__simulatorDebug`（仅开发）暴露了 `startRun / stopRun / setDelay / setEffortScale / setTerrain / setCamera / probeOnnx / policyState / gamepadInfo / ball / kickBall / ballSpeed / ghostInfo` 等钩子，脚本化验证与取证都靠它。`simulatorGamepadInfo()` 在生产构建里同样可用。

---

## 测试

```bash
npm test
```

覆盖：MJCF 与契约一致性、策略选择、四元数与动作窗口、固定步长回路、网格包编解码、外观规则与缩略图、资产清单、Space 产物结构、构建产物等（用例数随迭代变化，以 `npm test` 输出为准）。`scripts/verify-policy-package.py` 另有一套针对策略包的 Python 校验（契约↔MJCF 对齐、fp32/int8 golden、资产哈希）。

### Bridge 视觉网格修复

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r scripts/requirements-visual-mesh.txt
.venv/Scripts/python scripts/repair-visual-meshes.py --robot bridge --meshes waist_yaw_link.STL --target-faces 80000
node scripts/pack-meshes.mjs --robot bridge
```

该入口用于胸壳视觉副本维护，只读取原始 STL，并写入 `public/robot/bridge/visual/`；不会改写原始 STL、MJCF、物理网格、关节或策略。视觉副本使用 0.75 mm 体素外壳重建、最大连通壳体、四元降面和 Taubin 平滑；打包时保留副本拓扑，不再二次降面。Linux / macOS 将上述 Python 路径换为 `.venv/bin/python`。

---

## 部署

### Hugging Face Space（人工发布）

源码仓库与 Space 部署克隆保持为两个独立仓库。部署克隆默认位于源码仓库的 `../zerothrobot-simulator-space`，可用 `--space-dir` 改为其他**相对源码仓库的路径**。脚本只同步 `dist-space/`，保留部署克隆的 `.git`，并拒绝把部署目录设为源码仓库本身或磁盘根目录。

```bash
# 预演：完整检查、构建、产物校验和差异统计；不改部署克隆，不推送
npm run deploy:space

# 实际发布：推源码与 Space，等待目标提交进入 RUNNING，再跑真实线上浏览器回归
npm run deploy:space -- --push
```

实际发布还需要一个可连接本机仿真页面的 Chrome DevTools 端点，默认是 `http://127.0.0.1:9222`，可用 `--cdp` 指定。浏览器回归始终打印实际目标 URL；线上目标默认由 Space 远端推导，也可用 `--space-url` 显式指定。

- 只有 `--push` 会修改部署克隆或调用 `git push`；预演可以在有未提交改动时运行。
- `--push` 要求两个工作区干净、源码在 `sim` 分支、Space 在独立部署克隆中，并在任何推送前完成 CDP 预检。
- 任一测试、构建、产物检查或状态检查失败都会停止。线上回归失败时脚本返回非零并保留已推送提交，不自动回滚。
- GitHub 与 HF 凭据只由系统 Git 凭据管理器提供；不要把令牌放进命令行、环境配置、脚本或日志。命令输出会脱敏。
- Space 部署提交信息记录对应的源码提交短哈希，便于追溯。

### 浏览器回归

```bash
# 默认检查本地开发服务器；也可以显式指定任何静态站点
npm run test:browser -- --url http://127.0.0.1:5173/ --profiles desktop,phone

# 旧入口保留兼容，内部调用同一实现
node scripts/capture-product-appearance.mjs
```

`verify-browser.mjs` 是发布验收的唯一入口；`capture-m1-refinements.mjs`、`capture-m3-refinements.mjs`、`capture-minimal.mjs`、`audit-ui.mjs` 和 `preview-shots.mjs` 只保留各自的专项截图用途，共用 `scripts/lib/browser-harness.mjs` 的 CDP、超时、异常收集与关闭逻辑。

### 其他静态托管

`npm run build` 后，`dist/` 可直接服务；`BASE_URL=/子路径/` 可改 basename。

---

## 约定

- 提交信息跟随 conventional commits（`feat/fix/chore/test/docs` + 范围）
- 资产改动（策略、动作、网格）要连 `docs/`（本地维护，不入库）里的契约说明一起更新
- 只在 `src/simulator` 与 `public` 里加仿真器相关代码；站点页面、文档站不属于本仓库
