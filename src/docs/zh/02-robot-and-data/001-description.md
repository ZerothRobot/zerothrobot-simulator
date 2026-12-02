---
category: 机器人描述 / origo-description
title: URDF、MJCF、USD 与网格
h1: 机器人描述
group: 机器人与数据
order: 3
source: origo-description
sourceUrl: https://github.com/ZerothRobot/origo-description
---

`origo-description` 是 Origo 机器人描述的权威来源，定义机器人的几何、运动学与执行器参数。关节顺序、限位和执行器增益出现差异时，以本仓库为准。

## 机器人规格 {#specification}

- 自由度：**21**（12 个腿部关节、1 个躯干关节、8 个臂部关节）。
- 关节类型：全部为铰链关节，另有 1 个浮动基座。
- 资产格式：URDF（源模型）、MJCF（MuJoCo）、USD（Isaac）。
- 网格：Origo 机器人 STL 网格位于 `assets/origo/meshes/`。

## 资产格式 {#formats}

`assets/origo/urdf/origo.urdf` 是源模型；`assets/origo/mjcf/origo.xml` 用于 MuJoCo；`assets/origo/usd/` 用于 Isaac Sim 与 Isaac Lab。三套格式的关节集合、顺序、旋转轴和限位应保持一致。

## Python API {#api}

安装包后可从 `origo_description` 读取关节、限位、执行器和资产路径，例如 `JOINT_NAMES`、`get_joint_limits()`、`get_joint_axis()`、`get_mjcf_path()`。
## 参考文献 {#references-001-description}

1. Origo 项目对应仓库与文档，当前文章页面所列来源。 [来源](https://github.com/ZerothRobot/origo-description)
