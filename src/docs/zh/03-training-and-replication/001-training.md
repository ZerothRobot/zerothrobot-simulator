---
category: 强化学习 / origo-rl-*
title: 在仿真中训练 Origo
h1: 训练与部署
group: 训练与复刻
order: 5
source: origo-rl-mjlab / origo-rl-isaaclab
sourceUrl: https://github.com/ZerothRobot/origo-rl-mjlab
---

Origo 提供两个独立的强化学习训练后端。两者训练目标相同，但物理仿真和依赖环境不同。

## origo-rl-mjlab {#mjlab}

基于 `mjlab 1.2.0`、MuJoCo-Warp 和 RSL-RL，定义速度跟踪、动作跟踪、起身、AMP 行走与恢复任务。

```bash
conda activate origo_mjlab
cd origo-rl-mjlab
python scripts/train.py Origo-Flat
python scripts/play.py Origo-Flat --agent zero
```

## origo-rl-isaaclab {#isaaclab}

基于 Isaac Lab，使用 USD 机器人资产，提供 `Origo-Tracking-v0`、`Origo-Play-v0` 和 `Origo-Run-v0` 等任务入口。具体安装步骤以 Isaac Lab 官方环境和仓库 README 为准。

## 策略导出 {#export}

训练完成后可导出 ONNX，用于 sim2sim 验证和部署。官网 Simulator 页面当前加载本地 Origo AMP ONNX 策略，用于浏览器内展示。
## 参考文献 {#references-001-training}

1. Origo 项目对应仓库与文档，当前文章页面所列来源。 [来源](https://github.com/ZerothRobot/origo-rl-mjlab)
