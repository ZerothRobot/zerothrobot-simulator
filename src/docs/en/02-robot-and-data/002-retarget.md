---
category: Motion Retargeting / origo-retarget
title: From Human Motion to Robot Motion
h1: Motion Retargeting
group: Robot and Data
order: 4
source: origo-retarget
sourceUrl: https://github.com/ZerothRobot/origo-retarget
---

`origo-retarget` converts public human-motion datasets or source-robot motion into joint trajectories that Origo can execute. These trajectories can serve as reference motions for reinforcement-learning training.

## Three-Stage Pipeline {#pipeline}

1. **Replay / keypoint extraction:** Extract skeletal keypoints from SMPL-X NPZ files or source-robot CSV files.
2. **Retargeting:** Map the motion into Origo joint space using inverse kinematics with mink and MuJoCo.
3. **Visualization:** Play the target robot side by side for manual review and metric checks.

## Common Entry Points {#commands}

For source-robot motion, use `scripts/robot_replay.py` and `scripts/robot_retarget.py`. For SMPL-X motion, use `scripts/smpl_replay.py` and the same retargeting entry point. Batch workflows are available through `bash/retarget_from_robot.sh` and `bash/retarget_from_smplx.sh`.

## Validation and Preview {#validation}

`tool/render_compare.py` exports MP4 videos or frame montages. `tool/motion_metrics.py` reports foot height, IK residuals, joint-limit violations, and NaN values. The Simulator page displays policies and models; it does not replace numerical validation in this pipeline.
## References {#references-002-retarget}

1. Origo repository documentation and source materials for this article. [Source](https://github.com/ZerothRobot/origo-retarget)
