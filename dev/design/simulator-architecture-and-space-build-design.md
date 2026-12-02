# Simulator 模块边界与 Space 构建设计

## 目标

将 Simulator 页面入口收敛为模块装配层，按策略运行、用户输入、地形编辑、遥测显示与仿真生命周期拆分实现；在运行前校验机器人与策略资源契约。新增独立 Space 构建命令，只产出 Simulator 页面及其运行资源，保留现有完整网站构建命令和源码文档。

## 模块边界

| 模块 | 职责 |
|---|---|
| `src/simulator/main.js` | 创建共享仿真状态与场景，组装各功能模块，协调模块切换和页面启动。 |
| `src/simulator/policy-runtime.js` | 构造机器人策略观测、执行 ONNX 推理、校验输出并应用控制。 |
| `src/simulator/user-controls.js` | 管理键盘、手柄、虚拟摇杆、速度命令与导航目标交互。 |
| `src/simulator/terrain-editor.js` | 管理地形编辑控件、画布交互、导入导出和场景应用回调。 |
| `src/simulator/telemetry.js` | 绘制动作曲线及显示仿真状态。 |
| `src/simulator/simulation-lifecycle.js` | 管理仿真启动、停止、固定步进调度与页面隐藏暂停。 |
| `src/simulator/config.js`、`src/simulator/catalog-validation.js` | 声明机器人和策略资源契约，并在启动时校验默认策略、机器人映射、维度及控制参数。 |
| `vite.space.config.js`、`scripts/finalize-space-build.mjs` | 以 `simulator/index.html` 为唯一入口构建 Space 文件，按机器人与策略配置复制必需资源，并整理为 `dist-space/index.html`。 |
| `package.json`、`README.md` | 增加独立 Space 构建命令及其 Hugging Face Space 配置。 |

## 运行与构建约束

- 保留 `npm run build` 的完整网站、文档预渲染和现有测试约定。
- 新增 `npm run build:space`，用于只构建 Simulator 页面和其依赖的机器人模型、策略、动作样例、WASM、品牌资源及样式脚本。
- Space 构建不得生成首页、交互式文档页、静态文档页或 `/playground/` 入口。
- Hugging Face Space 使用 `app_build_command` 执行 `npm run build:space`，并以 `dist-space/index.html` 为应用入口；仓库源码仍可包含完整网站与文档。
- 机器人和策略配置必须引用已注册的机器人、默认策略及可执行资源；关节映射、执行器映射、姿态、动作缩放、增益、限幅和模型输入输出维度必须一致。策略来源元数据仅记录已核实的信息，不补写推测内容。
- 策略输入、物理步进和画面渲染的时间语义保持现有行为。线程迁移不属于本次实现范围；若未来实施，需由性能测量支持并单独设计验证。

## 验收

- 机器人与策略契约校验能指出无效机器人引用、默认策略不匹配、向量长度错误及无效输入输出维度，并有单元测试覆盖。
- 策略运行、用户输入、地形编辑和遥测代码有独立模块边界；`main.js` 负责组装和跨模块协调。
- `npm run build`、`npm run build:space` 与 `npm test` 通过，原有完整网站构建产物仍包含首页、文档页及预渲染文章。
- `npm run build:space` 成功生成 `dist-space/index.html` 和运行所需静态资源；产物不包含首页入口、文档页、文档文章和旧地址页。
- 浏览器检查确认 Simulator 页面加载机器人和策略、可启动仿真，并且主要资源请求成功。
