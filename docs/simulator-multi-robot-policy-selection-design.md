# 仿真器多机器人与策略选择设计

## 目标

仿真器按“机器人 → 策略”组织可运行配置，并显式区分 `tracking` 与 `velocity`：`tracking` 表示全身动作跟踪，`velocity` 表示速度指令控制。仅速度指令策略允许通过双击地面设定行走目标。

## 模块边界

| 模块 | 职责 |
|---|---|
| `src/simulator/config.js` | 声明机器人、策略归属、任务类型、策略文件和推理控制参数。 |
| `src/simulator/main.js` | 按当前机器人填充策略选项；依据策略任务类型开放速度控件和双击导航。 |
| `simulator/index.html`、`src/simulator/style.css` | 展示机器人和策略两个连续选择项及当前策略任务类型。 |
| `public/robot/<robot>/` | 保存该机器人可加载的 MuJoCo MJCF 和网格。 |
| `public/policies/<robot>/<task>/` | 按机器人及 `tracking`、`velocity` 任务类型保存策略和必要元数据。 |
| `public/motions/<robot>/tracking/` | 保存全身动作跟踪策略使用的动作片段。 |
| `tests/` | 验证任务类型、机器人过滤和导航门控规则。 |

## 选择与目录规则

1. 先选机器人；机器人变更后，仅显示该机器人的策略，并加载其默认策略。
2. 策略配置必须声明机器人键和任务类型；任务类型使用 `tracking` 或 `velocity`。
3. `tracking` 显示全身动作跟踪说明和动作片段选择，不接受速度命令及双击导航。
4. `velocity` 显示速度命令控件；满足策略范围与场景限制时，双击地面生成导航目标。
5. 机器人模型按机器人键分目录；策略按机器人和任务类型分目录；跟踪动作按机器人分目录，避免新增机器人时混放资源。

## 资产接入条件

新增机器人必须具备可由浏览器 MuJoCo 加载的 MJCF、完整网格、关节与执行器顺序，以及与策略对应的输入输出维度和预处理配置。M1-EDU 已由本地 URDF 与网格生成网页 MJCF，并接入 18 维速度策略；策略输入为 5 帧 × 47 维，输出 18 维。`model_estimator.onnx` 的 45/225 维输入与 12 维输出不匹配该机器人策略，未注册为可运行策略。Bridge 资产已从 `/home/zero/Zeroth/M3` 接入；Cuboi Mini3 策略从 `/home/zero/Zeroth/supermimic-M3/weights/release/cuboi-mini3-seed0/policy-package/policy.onnx` 接入，输入为 10 帧 × 69 维观测历史、520 维参考目标，输出 21 维动作。页面统一使用机器人键 `bridge`，显示名称为 Bridge。

## 验收

- M1-EDU、Bridge 与 Origo 可分别选择；策略列表仅显示当前机器人的策略。
- Origo 的速度策略标记为 `velocity`，SuperMimic 标记为 `tracking`。
- 双击导航不依赖具体策略键，仅对 `velocity` 策略生效。
- 机器人切换后的策略列表只包含当前机器人的策略。
- 运行 `npm test` 通过。
