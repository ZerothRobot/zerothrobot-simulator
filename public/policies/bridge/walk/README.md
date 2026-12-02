# Mini3 Walk（98_01）

- 权重：`sdk_98_01.onnx`（板卡安装名），本目录重命名为 `bridge-walk-98-01.onnx`。
- SHA-256：`abf0e7c549e4d1207ba59ef4d9a7ffc44ad45416843c0078bfa315844178e888`（与部署包、板卡回读一致）。
- 来源：`openbridge-walk-20261120` 部署包（2026-11-20 导出，含 `walk_alignment.json`、`sdk-ros.yaml`、`sdk-deploy.toml`）。

## 对齐要点

| 项 | 值 |
|---|---|
| 输入 | `obs` float32 `[1,720]` = 72 维单帧 × 10 帧（旧→新） |
| 输出 | `actions` float32 `[1,21]`（模型序） |
| 动作换算 | `target = default + 0.25 × clip(action, ±100)` |
| 控制频率 | 50 Hz（仿真器策略周期 20 ms） |
| 观测缩放 | 全部 1.0，整帧裁剪 ±100 |
| 指令范围 | vx −0.4~0.5、vy ±0.3、yaw ±1 |
| 默认站姿 | 髋 −0.4、膝 0.8、踝 −0.4（比 SuperMimic 更深） |

关节序换算（模型序 → 仿真器关节序）：
`[0, 6, 12, 1, 7, 13, 17, 2, 8, 14, 18, 3, 9, 15, 19, 4, 10, 16, 20, 5, 11]`
差异只在腰部：模型把 `waist_yaw_joint` 放在物理序第 16 位，仿真器放在第 12 位。

离线对照样本（`walk_alignment.json` 的 `offline_reference`）已内联到
`src/simulator/bridge-walk.js` 的 `BRIDGE_WALK_REFERENCE`，用 `__simulatorDebug.bridgeWalkSelfTest()` 现场核对。
