# Mini3 四动作模型包：需要补充的资产与参数清单

> 依据：`Mini3-Cuboi-四动作-runtime-contract`（模型包 v1.0 / v1.1 四动作 + `Mini3四动作策略-模型包与复现.md`）
> 背景：策略侧（ONNX + 契约 + 动作 npz）已能在我们的 MuJoCo 仿真里跑起来，四个动作都能跑完整段并站稳，
> 关节跟踪误差 mean 0.097 rad。**但后空翻/后团身翻不起来**（机身倾角峰值 109°/41°，参考是 177°/178°），
> 而这是验收结论里的关键差异。为把闭环复现到你们的结论，需要下面这些**文档里提到、但包内没有**的东西。

## 一、我们已经确认过的事（避免重复排查）

| 已经做的对照 | 结果 |
|---|---|
| 用包内 golden 复现 v1.0 / v1.1 推理 | 误差 2.5e-7 / 3.6e-7（与契约容差 1e-5 相比可忽略） |
| int8 量化误差 | 对 fp32 rms 0.0088~0.0132 rad；闭环影响 0.004 rad（**不是量化的锅**） |
| 固定时延 IMU 20 ms + 电机 8 ms | 已实现；后空翻从"倒地"变成"翻一半能站住" |
| 参考根姿态首帧归一化 | 已实现；Breaking 从"趴地"变成"全程站住" |
| 关节限位对照 | 只有踝横滚超出（参考 ±0.35 / 模型 ±0.26），已放宽到 ±0.36 |
| 契约 `effort_limit` / `joint_armature` / `joint_damping` / `joint_frictionloss` / `foot_friction` / `foot_solref` / `ankle_motor_torque_limit` | **已逐项对齐**（此前踝 armature 0.01 vs 契约 0.05、hip/knee frictionloss 1.052 vs 0.477/0.53、缺 ankle/arm damping、碰撞 solref 0.005 vs 0.0225）；`verify-policy-package.py` 会逐项校验 |
| 参考姿态分量顺序 | 资产是 `[x,y,z,w]`，契约写的是 wxyz；此前按 wxyz 取 w 导致参考姿态错误。修正后**后空翻倾角峰值 177.1°（参考 176.7°）、后团身 168.6°（参考 177.5°）**，翻转类动作已跑通 |
| 力矩上限 ×1/×2/×3 | 倾角峰值完全不变（109~116°）→ 不是饱和 |
| 地面摩擦 0.6 / 0.9 / 1.2、球场地形 vs 平地 | 完全不变 → 不是打滑、不是场地 |

结论：**差距在刚体与接触资产层，靠调参补不出来。**

## 二、P0：复现"落地细节"与随机时延结论仍需要

1. **Mini3 v0.3.1 的机器人资产本体**
   - 契约里只写了 `robot_identity_source: export-time local Mini3 assets`，没有任何文件或哈希。
   - 需要：MJCF（含 meshes）**或** URDF + 全部 mesh + 每个 link 的 `mass / pos / quat / diaginertia`。
   - 特别需要：**脚底碰撞几何**（geom 类型与尺寸、脚垫位置与厚度、`condim`、`priority`）。
   - 我们的模型：总质量 13.0 kg、24 个惯量块、脚底为 mesh collision、`condim 3`。请确认与你们的是否同源；若不是，请以你们的为准。
   - 落地判定用：脚底/小腿/手部是否会与地面接触（影响 backflip "手臂触地"这一验收描述）。

2. **`src/supermimic/sim2sim/physics.py`**（文档第 50 行点名）
   - 我们的 PD 是 `torque = kp*(default + 0.25*raw − q) − kd*dq`，50 Hz 策略 / 500 Hz 物理、`timestep 0.002`。
   - 需要确认：PD 的**更新频率**、`q/dq` 是否滤波、时延注入的具体位置（观测侧还是执行器侧）、
     torque 是否在 `effort_limit` 之外还有 `ankle_motor_torque_limit` 的二次限幅、reset 时是否注入参考根速度。

3. **`src/supermimic/sim2sim/policy.py` + `scripts/eval_three.py`**（文档第 46、50 行）
   - 需要它们作为"喂数顺序"的对齐基准：`obs_hist` 的块拼接顺序、`ref_*` 五个张量的组装、
     首帧历史填充、`previous_action` 取哪一拍、有没有对 raw_action 做 clip。
   - 我们目前的实现：观测块拷贝 10 帧后按块优先展平；参考按 `+1..+10`（关节/速度/根位置/根线速度）与 `0..+11`（根姿态）取窗，末帧 clamp。

## 三、P1：影响验收一致性（结论数字对不对得上）

4. **`scripts/export_three_v11.py` 的 `feeds()` 与 `sim_results`**（文档第 50 行）——双版本闭环对照的原始实现。

5. **五组随机时延的采样方式**：文档写"五组随机时延复测分别为蒙古舞 5/5、breaking 5/5、backflip 4/5、backtuck 0/5"，
   需要：时延分布（IMU 与电机的随机范围）、随机种子、每组的判定标准（什么算"通过"）。

6. **验收指标的计算脚本**：`mujoco-smoke.json` 里的 `same_state_target_max_abs_rad`、`final_root_xy_error_m`，
   以及"累计转角比参考少约 51°"里的**累计转角**具体怎么算（哪根轴、是否取绝对值累加、采样率）。
   - 我们现在用"机身倾角峰值"和"姿态变化累加"两种代理指标，可能和你们的定义不同。

7. **几个语义细节**（契约里写了但不够判定）：
   - `ref_root_orientation`：契约写 `quantized WXYZ quaternion`，但 npz 里的数值以 **xyzw** 读才自洽（首帧为单位姿态）。
     请确认量化/存储顺序，以及是否需要按某种 scale 还原。
   - `joint_velocity` 参考：有限差分还是滤波后的速度？
   - `previous_action`：是策略原始输出，还是 clip 之后的？
   - 训练与验收的 **termination** 条件（什么情况提前结束 episode）。

## 四、P2：长期维护用

8. 训练侧：`scripts/train_bones_s2r.py`、`config.json`（含观测/动作延迟配置、奖励与 termination）、
   `DANCE_ROOT/data/manifest.json`、`release/selected.pt`。
9. 参考视频（文档提到"视频同款动作"）：用于逐帧目视比对，尤其是 backflip 与 backtuck。
10. `scripts/package_three.py`、`CONTRACTS/tools/onnx_contract.py`：便于我们以后自己打同构的包。

## 五、最小可用请求（如果只能给一部分）

按投入产出比，**这三样就能解决当前 90% 的问题**：

1. Mini3 v0.3.1 的 MJCF（含 meshes）+ 脚底碰撞几何说明；
2. `sim2sim/physics.py`（PD / 时延 / reset / 接触设置）；
3. `sim2sim/policy.py`（观测与参考的组装顺序）。

任何形式都可以：tar.gz 打包、HF 仓库、或给一个 git 仓库 + commit sha。
如果资产有保密限制，至少给 **每个 link 的质量与惯量张量 + 脚底 geom 的尺寸与位置**，我们按数值重建。

## 六、附：我们这边的对照结果（便于你们定位）

| 动作 | 我们的结果 | 你们的验收结论 |
|---|---|---|
| 蒙古舞 | 全程站立（z 0.44~0.47），关节误差 0.109 rad | 通过 5/5 |
| Breaking | 全程站立（z 0.42~0.47），关节误差 0.37 rad | 通过 5/5 |
| 后空翻 | 起跳后翻到约 109° 后砸地、最终站回（z 末 0.475） | 通过（手臂触地）4/5 |
| 后团身 | 蹲起后站住（z 末 0.454），倾角峰值仅 41° | 跑完整段但累计转角少，0/5 |

翻转类动作现在能翻过去了（倾角峰值与参考基本一致）。剩下需要你们补的是：
落地瞬间的姿态细节（backflip 手臂触地这类现象）、五组随机时延的复现条件、以及验收指标的确切定义。
