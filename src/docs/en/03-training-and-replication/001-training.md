---
category: Reinforcement Learning / origo-rl-*
title: Training Origo in Simulation
h1: Training and Deployment
group: Training and Replication
order: 5
source: origo-rl-mjlab / origo-rl-isaaclab
sourceUrl: https://github.com/ZerothRobot/origo-rl-mjlab
---

Origo provides two independent reinforcement-learning backends. They share training goals but use different physics simulators and dependency environments.

## origo-rl-mjlab {#mjlab}

Built on `mjlab 1.2.0`, MuJoCo-Warp, and RSL-RL. It defines velocity tracking, motion tracking, stand-up, AMP locomotion, and recovery tasks.

```bash
conda activate origo_mjlab
cd origo-rl-mjlab
python scripts/train.py Origo-Flat
python scripts/play.py Origo-Flat --agent zero
```

## origo-rl-isaaclab {#isaaclab}

Built on Isaac Lab and USD robot assets. It provides task entry points such as `Origo-Tracking-v0`, `Origo-Play-v0`, and `Origo-Run-v0`. Refer to the Isaac Lab environment and repository README for installation instructions.

## Policy Export {#export}

After training, export policies to ONNX for sim2sim validation and deployment. The website Simulator currently loads a local Origo AMP ONNX policy for in-browser demonstration.
## References {#references-001-training}

1. Origo repository documentation and source materials for this article. [Source](https://github.com/ZerothRobot/origo-rl-mjlab)
