# Origo SuperMimic 浏览器动作跟踪设计

## 目标

在 `origo-web` Simulator 中加入 Origo SuperMimic 控制策略，并提供可直接调用的全身动作轨迹示例。用户可切换控制策略、选择重定向轨迹，并在同一视口中叠加蓝色参考虚影与机器人实体。

## 现有依据

- `origo-supermimic/baseline/baseline.pt` 对应训练迭代数 94000；仓库评估记录为归一化回报 0.8177，40 段中 0 段提前终止。网页 ONNX 文件的 SHA-256 应与 `baseline/baseline.onnx.json` 一致。
- 检查点策略使用 10 帧观测历史、10 帧未来目标；Origo 有 21 个关节，策略观测维度为 75，单帧目标维度为 57。
- 网页动作目录仍包含既有四段 Origo 重定向参考轨迹；参考轨迹驱动策略推理，机器人状态由 Web MuJoCo 仿真产生。新增动作须核验来源许可后再打包。
- SuperMimic 控制周期为 20 ms。策略动作以机器人默认关节位置为中心，按机器人关节 action scale 转成目标位置，并使用训练时的执行器刚度、阻尼和力矩上限。

## 模块边界

| 模块 | 职责 |
|---|---|
| `scripts/export-supermimic-policy.py` | 从指定训练检查点导出仅含策略网络的 ONNX 文件，并核对输入、输出维度。 |
| `public/policies/origo/tracking/origo-supermimic.onnx` | 浏览器加载的 Origo SuperMimic 策略。 |
| `public/motions/origo/tracking/origo-supermimic-samples.json.gz` | 从评估轨迹包筛选的行走、舞蹈、跳跃、跌倒起身四段 Origo 全身轨迹样例，每段约 12 秒；使用 50 Hz 帧数据并保留根位姿、根速度、关节角和关节速度。 |
| `src/simulator/supermimic.js` | 解析轨迹样例、构造策略观测历史和未来动作目标，封装角度、旋转及边界帧处理。 |
| `src/simulator/config.js` | 声明策略输入输出、控制周期、关节参数与轨迹资源元数据。 |
| `src/simulator/main.js` | 编排策略切换、轨迹播放、物理步进以及同场景虚影更新。 |
| `simulator/index.html`、`src/simulator/style.css` | 提供策略、动作选择控件及单场景监控界面。 |
| `tests/` | 校验轨迹包结构、策略资源、关节维度和关键特征构造。 |

## 交互流程

1. 用户在 Simulator 的策略选择器中切换到“Origo SuperMimic 全身动作跟踪”。
2. 加载 ONNX 策略及小型轨迹样例包，动作选择器列出舞蹈、跳跃、起身等已包含轨迹。
3. 选择轨迹并点击开始后，单视图以蓝色半透明机器人展示 50 Hz 参考姿态，实体机器人运行 Web MuJoCo 与 SuperMimic 策略。
4. 参考虚影与实体机器人使用同一帧计时。参考数据构造未来 10 帧目标；Tracker 根据当前机体状态、10 帧观测历史和目标推理动作。
5. 片段结束后同步回到起始帧。切回其它策略时恢复原 Simulator 的控制流程。

## 观测与目标契约

策略观测单帧按训练代码次序拼接：`q - q_default`、关节速度、根部坐标系角速度、投影重力、上一策略动作、机器人根部相对于当前参考根部的 6D 旋转表示。最近 10 帧组成历史输入。

每个未来目标帧按以下顺序编码：当前根部朝向局部坐标中的相对位置、相对旋转矩阵左侧 3×2 子矩阵按行展平、参考根部局部线速度、参考根部局部角速度、关节角、缩放 0.1 的关节速度。连续 10 帧构成目标输入。轨迹以 50 Hz 采样；超过末帧的目标采用末帧姿态并将速度置零。

## 显示方案

同一 Three.js 场景叠加实体机器人和蓝色半透明参考机器人；参考模型按轨迹帧更新根位姿与关节角，实体模型使用 Web MuJoCo 当前状态。HUD 显示轨迹名称与播放时间。Xbox 标准手柄的左摇杆控制前后和横移，右摇杆水平轴控制转向。用户可以录制仿真状态并导出 JSON 动画资产。

## 验收

- Origo AMP 与 Origo SuperMimic 策略可在 Simulator 中切换。
- SuperMimic 输入历史、未来目标和动作维度分别为 `10×75`、`10×57` 和 `21`，符合baseline 检查点训练配置。
- 样例选择、重置、播放及片段循环正常；单视口叠加显示参考虚影和受控实体。
- 策略切换后能释放会话并恢复原策略的控制周期和输入构造。
- `npm run check` 通过；策略导出脚本对检查点输出的 ONNX 可由 ONNX Runtime Web 加载。
