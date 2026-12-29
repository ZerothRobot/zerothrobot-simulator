# ZerothRobot Simulator

[English](README.md) · **简体中文** · **[在线体验](https://huggingface.co/spaces/ZerothRobot/ZerothRobot-simulator)**

在浏览器中运行人形机器人控制策略，操控机器人攀登阶梯、踢足球，或观察机器人跟踪舞蹈动作。

<p align="center">
  <a href="media/bridge-breakdance.gif"><img src="media/bridge-breakdance.gif" width="32%" alt="Bridge 跟踪霹雳舞步"></a>
  <a href="media/m1-edu-spiral.gif"><img src="media/m1-edu-spiral.gif" width="32%" alt="M1-EDU 跟踪螺旋舞动作"></a>
  <a href="media/roborigo-stairs.gif"><img src="media/roborigo-stairs.gif" width="32%" alt="Roborigo 在速度指令控制下攀登阶梯"></a>
</p>

MuJoCo 通过 WebAssembly 执行物理仿真，Three.js 渲染场景，策略推理在浏览器本地完成。在线体验无需安装。

## 体验三组演示

仿真器默认以 M1-EDU 进入足球场。桌面端在左上角切换机型，在底部主控条选择策略。移动端在顶部选择机型、策略和动作。

1. **Bridge · 21 自由度** — 选择「全身动作跟踪」，点击当前动作名称，在列表中选择「霹雳舞」。
2. **M1-EDU · 18 自由度** — 选择「全身动作跟踪」和「螺旋舞」。调低仿真速度可以观察手臂与步态的配合。
3. **Roborigo · 21 自由度** — 选择「速度跟踪」，在「场景」中选择「阶梯」，按住 **W** 前进。开启「物理透镜」可查看足部接触力和质心位置。

| 操作 | 功能 |
| --- | --- |
| W / S、A / D 或方向键 | 前进、后退、横移 |
| Q / E | 左转、右转 |
| 双击或长按地面 | 行走至指定位置 |
| 拖动机器人或足球 | 对机身施力或移动足球 |
| 虚拟摇杆或手柄 | 左摇杆控制移动，右摇杆控制转向 |
| Esc 或点击动作列表外部 | 收起桌面端动作列表 |

「场景」提供足球场、平地训练场、坡道、阶梯、随机方块和综合障碍。「遥测」显示推理耗时、控制频率、机体位置、接触点数量和姿态角曲线。移动端的比分与仿真速度位于「更多」菜单。

## 快速开始

建议使用与持续集成环境一致的 Node.js 22，并安装 npm 和 Git LFS。仓库中的机器人网格、动作和 ONNX 模型使用 Git LFS 管理。

```bash
git lfs install
git clone https://github.com/ZerothRobot/zerothrobot-simulator.git
cd zerothrobot-simulator
git lfs pull
npm ci
npm run dev
```

打开 [localhost:5173](http://127.0.0.1:5173/) 或 Vite 输出的地址。可用 `npm run dev -- --port 5174` 指定端口。首次运行时，`assets:compress` 会打包 STL 网格并压缩策略和动作文件，后续运行会复用缓存。若克隆后无法加载模型，可用 `git lfs status` 检查文件，再执行 `git lfs pull`。

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发服务器（HMR） |
| `npm run build` | 构建单页站点到 `dist/`，并裁剪运行时不读取的原始资源 |
| `npm run build:space` | 构建 Hugging Face Space 专用产物到 `dist-space/` |
| `npm test` | 运行 Node.js 主测试集 |
| `npm run test:quantization` | 运行量化回归测试 |
| `npm run check` | 执行两种构建、主测试集和量化回归测试 |
| `npm run test:browser` | 统一的桌面／手机、机器人外观与 Bridge 全身动作浏览器回归 |
| `npm run deploy:space` | 人工触发的 Space 发布预演；加 `-- --push` 才实际推送 |
| `npm run assets:compress` | 打包视觉与物理网格，压缩资源并更新体积清单 |

页面入口就是仓库根目录的 `index.html`，开发与构建都是单页。

---

## Bridge 倒地起身

启动后打开 [Bridge 速度跟踪](http://127.0.0.1:5173/?robot=bridge)，快速拖拽上身并松开。倒地后 Walk 退出，仿真器在等待期间施加阻尼和柔性限位。按策略团队的对接要求，手柄摇杆须回中。网页将方向键和虚拟摇杆也视为移动输入。机身倾角在 31.8°～148.2°、最大关节角速度小于 0.5 rad/s、机身角速度模长小于 0.25 rad/s 时开始计时。每 2 ms 检查一次，连续满足 0.5 秒才允许起身。任一条件超限都会重新计时。

初始机体重力 x 分量 ≥ 0.5 时选择俯卧 F15L，否则选择仰卧 K27。首次按需加载对应权重，采用逐通道动态 INT8 量化，每套压缩后约 7.5 MB。先调整姿态，再用真实反馈预热网络，原包站起后保持末帧目标。仿真器在保持站姿 2 秒后交回 Walk。仅在姿态调整超时时，仿真器每次倒地最多重试 3 次，每次重试前都要重新满足全部启动条件。反馈越界或第 4 次尝试仍超时会中止起身，点击复位可回到 Walk。全身动作跟踪不会触发起身。

- 运行 `npm run test:getup` 验证对接包的 12 组初姿、末尾连续 2 秒的站姿与双脚承重、恢复行走和 8 组行走受冲击场景。使用本项目的 MuJoCo WASM、平地和实际策略，初姿只读取关节与机身位置、速度。该测试不等同于原生 MuJoCo 4.0 的逐帧哈希校验，也不保证每种跌倒都能恢复。
- 重新导入时使用安装了 NumPy 的 Python 执行 `python scripts/import-bridge-v2.py <解压后的模型目录> <解压后的get_up_contract目录>`。安装 onnx 和 onnxruntime 后执行 `python scripts/quantize-bridge-getup.py` 生成 INT8 副本，保留 FP32 原件，再运行 `npm run assets:compress`。模型来自 [mini3_develop_v2.0](https://github.com/ZerothRobot/openbridge-description/tree/mini3_develop_v2.0)，OBJ 按原三角面转换为 STL。仅用于浏览器仿真。

## 手柄设置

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
- 根据模型时间步长计算每个策略周期内的物理子步数。策略频率为 50 Hz、物理步长为 2 ms 时，每个周期执行 10 个物理子步
- 关节驱动是力矩 PD：`τ = kp·(defaultPose + action·actionScale − q) − kd·dq`，逐关节按 `effort` 截断
- Bridge 全身动作跟踪的部署参数：IMU 20 ms 延迟（1 拍）、电机 8 ms 延迟（4 个物理子步），Bridge 踝关节另有 25 N·m 力矩上限
- 页面隐藏时暂停物理仿真、推理和渲染，返回页面后恢复。手柄继续轮询

### 策略与量化

符合条件的 FP32 多层感知机通过 [mlp-policy.js](src/simulator/mlp-policy.js) 执行前向计算，其他模型由 ONNX Runtime Web 执行。

| 策略 | 机器人 | 观测 | 模型 |
|---|---|---|---|
| 速度跟踪 | Roborigo / Bridge / M1-EDU | 各自的速度指令拼帧 | fp32 小模型（1–2 MB） |
| 全身动作跟踪 | M1-EDU | 600 个历史观测值与 460 个目标值 | INT8 |
| 全身动作跟踪 | Roborigo | 10 帧观测 + 10 帧未来目标 | SuperMimic int8（8.0 MB，fp32 31.7 MB） |
| 全身动作跟踪（四动作） | Bridge | `obs_hist[1,690]` + 5 路参考张量 | int8 动态量化（8.2 MB，fp32 30.8 MB） |

四动作模型（蒙古舞 / 霹雳舞 / 后空翻 / 团身后空翻）实测 int8 与 fp32 的闭环差异：倾角峰值差 ≤ 1.3°，落地高度一致，推理快约 1.7 倍；模型层误差 rms 0.009–0.013 rad、峰值 0.068–0.143 rad。量化脚本用 `per_channel=True`，关掉会退化到 rms 0.025 / 峰值 0.29 rad。

### 足球场景

- 场地 5 × 3.75 m，标线用 4:3 贴图（不受拉伸影响），围挡只挡球、机器人可穿过
- 球门按小场足球比例：门内 1.08 × 0.75 m、进深 0.35 m、柱半径 0.0089 m；形制是标准式（前立柱 + 横梁 + 斜撑到后底 + 地面侧梁 + 后底梁，顶部斜网 + 两侧三角网）
- 球：r 0.06 m、0.16 kg、`friction 0.6 0.01 0.01`、`solref 0.02 1`（MuJoCo 默认 `condim=3`，只吃滑动摩擦）
- 交互：按住球拖动可换位置；球心在两门柱之间越过球门线且高度不超过横梁即得分，比分 +1 并整场复位；`FOOTBALL.ballRollResist` 可开滚动阻力（0 = 关，实测 1.0 时 2 m/s 滚 1.41 m 停）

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
    mesh-pack.js           OMSH v2 网格包解码（int16 + meshopt）
    m1-tracking.js         M1-EDU 全身动作跟踪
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

`__simulatorDebug`（仅开发）暴露了 `startRun / stopRun / stepFrames / setCommand / setDelay / setEffortScale / setTerrain / setCamera / probeOnnx / policyState / gamepadInfo / ball / kickBall / ballSpeed / ghostInfo` 等钩子，脚本化验证与取证都靠它。`simulatorGamepadInfo()` 在生产构建里同样可用。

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

启动本地开发服务器和提供 Chrome DevTools Protocol 端点的 Chrome 实例。默认调试地址为 `http://127.0.0.1:9222`，可用 `--cdp` 指定其他地址。

```bash
npm run test:browser -- --url http://127.0.0.1:5173/ --profiles desktop,phone
node scripts/verify-layout.mjs --url http://127.0.0.1:5173/ --cdp http://127.0.0.1:9222
```

[verify-browser.mjs](scripts/verify-browser.mjs) 检查机器人外观和 Bridge 全身动作跟踪。[verify-layout.mjs](scripts/verify-layout.mjs) 检查分辨率切换、控件布局和暂停绘制。截图与检查脚本共用 [browser-harness.mjs](scripts/lib/browser-harness.mjs)。

### 其他静态托管

执行 `npm run build` 后即可托管 `dist/`。在 POSIX 终端中可用 `BASE_URL=/subpath/ npm run build` 指定部署子路径。

## 贡献约定

提交信息遵循 Conventional Commits。仿真器代码位于 `src/simulator/`，运行时资源位于 `public/`。更新策略、动作或网格时，同步维护 `docs/` 中的本地契约说明。首页动图位于 [media](media/)。
