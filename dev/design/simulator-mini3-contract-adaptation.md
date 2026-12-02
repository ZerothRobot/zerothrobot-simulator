# Simulator 的 Mini3 契约适配

## 目标

Bridge（Mini3 v0.3.1）的 Cuboi 全身动作跟踪策略，按 `zeroth-robot-contracts` 的 **Robot Policy ONNX** 契约接入，并且用契约包自带的 golden 向量验收，而不是只靠肉眼看页面能不能动。

契约不是可选项：它规定了观测怎么拼、时间怎么对齐、动作怎么还原。任何一处自己发明，策略输出就会静默退化——机器人看起来还在动，但已经不是训练时的那套语义。

## 契约来源

| 项 | 值 |
|---|---|
| 契约 | `robot-policy-onnx`，`contract_version: 1.0` |
| 包名 | `supermimic-cuboi-mini3-seed0`（`package.version: 1.0.0`） |
| 交付物 | `cuboi-mini3-seed0-onnx.tar.gz`，SHA256 `a3f2cbcad0665d6e2117a6ba3b1e706a400ba6d19398f841432d82a1efaed69d` |
| 策略图 | `policy.onnx`，SHA256 `557a8843c460e616d3c819560e2613d0d5a72a85d031cdaf1a42da3a5f52dcbc` |
| 兼容目标 | `mini3_v031`（Zeroth / Mini3 / 0.3.1），控制接口 `com.zeroth0.mini3.joint_position` v1 |
| 部署副本 | `public/policies/bridge/tracking/bridge-cuboi.onnx`（与上图同哈希） |
| 内容标识 | `interface_id` `sha256:eef0004a…` / `package_id` `sha256:c274c4ca…` |

## ABI 对照

| 契约字段 | 取值 | 代码位置 |
|---|---|---|
| `inputs.obs_hist` | `[1, 690]` float32 | `bridge.js` 的 `formatBridgeHistory` |
| —— 单帧 | 69 = 关节位置 21 + 关节速度 21 + 机身角速度 3 + 重力方向 3 + 上一步动作 21 | `buildBridgeObservation` |
| —— 展平 | block-major：5 个块各连排 10 帧 | `BRIDGE_OBSERVATION_BLOCKS` |
| —— 时间 | 关节/速度/角速度/重力偏移 `-9..0`；上一步动作偏移 `-10..-1` | `initializeBridgeHistory` / `appendBridgeHistory` |
| —— 归一 | 关节位置相对 `default_position`；重力与角速度在 base 系 | `policy-runtime.js` 的 `bridgeInput` |
| —— 重置 | `repeat_first_sample`，不可得动作补零 | `initializeBridgeHistory` |
| `inputs.goal` | `[1, 520]` float32 | `buildBridgeGoal` |
| —— 单帧 | 52 = 参考关节位置 21 + 参考关节速度 21 + 重力 3 + 角速度 3 + 线速度 3 + 高度 1 | `BRIDGE_GOAL_FRAME_SIZE` 等常量 |
| —— 打包 | `interleaved_blocks`，stride 52，时间偏移 `+1..+10` | 同上 |
| `outputs.raw_action` | `[1, 21]` float32 | `policy-runtime.js` |
| 逻辑输出 | `joint_position_target = default_position + 0.25 × raw_action`（rad） | `config.js` 的 `actionScale` 全为 `.25` + `applyControl` |
| `runtime.control_period_s` | `0.02`（50 Hz） | `MUJOCO_TIMESTEP(0.002) × POLICY_PHYSICS_STEPS(10)` |
| `joint_sets.policy_joints` | 21 个关节，顺序固定 | `robots.bridge.jointNames` |

## 验证方式

契约包的 `tests/*.npz` 是源级 golden 向量。浏览器侧测试不能直接读 npz，因此先转成 JSON：

```bash
python scripts/export-mini3-fixtures.py \
  --package path/to/cuboi-mini3-seed0/policy-package \
  --output tests/fixtures/mini3
```

导出为 `float32` 小端 base64，附 `manifest.json` 记录包名、策略哈希与契约哈希。三个用例：

| 用例 | tick | 覆盖点 |
|---|---|---|
| `reset20` | 20 | 重置语义、首帧铺满历史、上一步动作补零 |
| `turning22` | 22 | 转向过程中的观测历史与参考目标 |
| `boundary22` | 22 | 参考窗口末端与 clamp 行为 |

`tests/mini3-contract.test.mjs` 覆盖四层：

1. **配置对齐**：关节顺序、`inputSize/goalSize/historyLength`、`actionScale`、`defaultPose` 与契约声明逐个比对
2. **文件身份**：`public/` 里的策略哈希等于契约包登记的 `policy.onnx` 哈希
3. **观测装配**：从 golden 向量反推每个 tick 的原始状态，走 `buildBridgeObservation → initialize/append → formatBridgeHistory`，与 `feature/policy/obs_hist/*` 逐块逐元素比对
4. **推理链路**：装配出的 `obs_hist` + 由 golden 向量按 stride 52 还原的 `goal` 喂进 ONNX，`default_position + 0.25 × raw_action` 与 `output/joint_position_target` 比对

容差不是本项目自定的：它来自契约包 `onnx_contract.yaml` 的 `tests[].tolerance`（三个用例均声明 `absolute = relative = 1e-5`）。导出脚本会解析该字段写入 fixture，测试再从 fixture 读取，并按契约口径用 `atol + rtol × |expected|` 判定，因此包内声明变更时会自动跟随。

实测容差占用：观测装配 **0%**（位级相同），关节目标 **4.4%**（约 23 倍余量）。

### 实测结果

| 检查 | 最大绝对误差 |
|---|---|
| 观测装配（重置/转向/边界三组） | **0**（逐位一致） |
| 推理链路关节目标 | **1.79e-7** |

### 测试有效性

为确认测试不是空跑，做了两处故意破坏：

| 人为错误 | 误差 |
|---|---|
| 观测块顺序写错 | `3.13e-1`（超限 4 个数量级，必失败） |
| 动作缩放用 0.24 而非 0.25 | `1.04e-2`（超限 3 个数量级，必失败） |

## 未覆盖的边界

| 边界 | 说明 |
|---|---|
| **参考目标来源** | 契约把 `goal` 定义为运行期在线输入（未来 1..10 帧）。当前 Simulator 使用静态参考（每帧只有 `gravity = [0,0,-1]` 和根部高度），因此机器人保持默认位姿站立，**不会跟随动作**。接真实动作需要 50 Hz、每帧可推出 21 关节位置/速度 + 根部重力/角速度/线速度/高度的片段；仓库内暂无 Mini3 动作数据。 |
| **PD 增益** | `kp/kd/effort` 不在契约内，属于部署侧。Bridge 使用 `config.js` 的 `bridgeKp/bridgeKd/bridgeEffort`。增益与训练环境不一致时，即使 ABI 全对也会站不住。 |
| **MJCF 来源** | `public/robot/bridge/bridge.xml` 是衍生场景（执行器改为 `<joint>_ctrl`），与 Mini3 官方 `mini3.xml` 不是逐字节同一文件；网格与官方资产逐字节一致。 |
| **生产者级对拍** | golden 向量是 feature 级（`feature/policy/...`），已验证「装配 + 打包 + 推理」；契约包未提供原始 source 流，因此「仿真状态 → 观测」这一步的传感器量（如 `cvel` 到 base 系角速度的换算）由实现侧保证，不在本测试范围内。 |

## 复现

```bash
npm install
npm test                      # 含契约对拍
node --test tests/mini3-contract.test.mjs   # 仅契约对拍
npm run build:space           # 校验 Space 产物仍可构建
```

## 参考

- 契约规范：`zeroth-robot-contracts/contracts/robot-policy-onnx/`（SPEC / PRODUCERS / MOTION / SOURCE_REPLAY、JSON Schema）
- 权重与复现记录：`supermimic/docs/WEIGHTS.md`、`supermimic/artifacts/weights-manifest.json`
- 证据：`supermimic/evidence/contract-pipeline-check-20261103.json`
