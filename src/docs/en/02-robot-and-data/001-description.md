---
category: Robot Description / origo-description
title: URDF, MJCF, USD, and Meshes
h1: Robot Description
group: Robot and Data
order: 3
source: origo-description
sourceUrl: https://github.com/ZerothRobot/origo-description
---

`origo-description` is the authoritative source for the Origo robot model, defining its geometry, kinematics, and actuator parameters. Use this repository as the source of truth when joint order, limits, or actuator gains differ.

## Robot Specifications {#specification}

- Degrees of freedom: **21** (12 leg joints, 1 torso joint, and 8 arm joints).
- Joint types: all joints are hinges, with one floating base.
- Asset formats: URDF (source model), MJCF (MuJoCo), and USD (Isaac).
- Meshes: Origo STL meshes are in `assets/origo/meshes/`.

## Asset Formats {#formats}

`assets/origo/urdf/origo.urdf` is the source model; `assets/origo/mjcf/origo.xml` is for MuJoCo; `assets/origo/usd/` is for Isaac Sim and Isaac Lab. The joint sets, ordering, rotation axes, and limits must remain consistent across all three formats.

## Python API {#api}

After installing the package, access joints, limits, actuators, and asset paths from `origo_description`, for example `JOINT_NAMES`, `get_joint_limits()`, `get_joint_axis()`, and `get_mjcf_path()`.
## References {#references-001-description}

1. Origo repository documentation and source materials for this article. [Source](https://github.com/ZerothRobot/origo-description)
