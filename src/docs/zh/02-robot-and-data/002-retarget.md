---
category: 动作重定向 / origo-retarget
title: 从人体动作到机器人动作
h1: 动作重定向
group: 机器人与数据
order: 4
source: origo-retarget
sourceUrl: https://github.com/ZerothRobot/origo-retarget
---

`origo-retarget` 将公开人体动作数据集或源机器人动作转换为 Origo 可以执行的关节轨迹，供强化学习训练作为参考动作使用。

## 三阶段流水线 {#pipeline}

1. **Replay / 关键点提取：** 从 SMPL-X NPZ 或源机器人 CSV 提取骨架关键点。
2. **重定向：** 通过 mink 与 MuJoCo 逆运动学映射到 Origo 关节空间。
3. **可视化：** 并排播放目标机器人，进行人工校验和指标检查。

## 常用入口 {#commands}

源机器人动作使用 `scripts/robot_replay.py` 和 `scripts/robot_retarget.py`；SMPL-X 动作使用 `scripts/smpl_replay.py` 和同一重定向入口；批量流程可使用 `bash/retarget_from_robot.sh` 或 `bash/retarget_from_smplx.sh`。

## 校验与预览 {#validation}

`tool/render_compare.py` 用于输出 MP4 或抽帧拼图，`tool/motion_metrics.py` 用于统计足底高度、IK 残差、关节越限和 NaN。Simulator 页面负责展示策略和模型，不替代该流水线的数值校验。
## 参考文献 {#references-002-retarget}

1. Origo 项目对应仓库与文档，当前文章页面所列来源。 [来源](https://github.com/ZerothRobot/origo-retarget)
