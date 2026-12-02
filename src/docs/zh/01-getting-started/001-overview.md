---
category: 项目概览 / origo
title: Origo 项目概览
h1: 一台可以被复刻的机器人
group: 开始使用
order: 1
source: origo
sourceUrl: https://github.com/ZerothRobot/origo
---

Origo 是一个面向开发者与极客的 3D 打印、全开源人形机器人项目。整机包含 **21 个自由度**，采用模块化关节模组，目标是降低真实人形机器人研究与实践的门槛。

## 项目能力 {#capabilities}

- **可打印：** 结构件以 3D 打印为主要制造方式，普通 FDM 设备即可参与。
- **可复刻：** 项目资料覆盖机器人描述、硬件、装配、标定与软件工具。
- **可训练：** 提供 mjlab 和 Isaac Lab 两类强化学习训练后端。
- **可部署：** 训练策略可以导出并进入实机部署流程。
- **可扩展：** 仓库按职责拆分，便于替换仿真、重定向和部署模块。

## 仓库组成 {#repositories}

`origo` 是文档与仓库索引；`origo-description` 是机器人描述的权威来源；`origo-retarget` 负责动作重定向；两个 `origo-rl-*` 仓库负责训练；`origo-deploy` 负责实机推理；硬件与外观资料分别位于 `origo-hardware` 和 `origo-appearance`。

## 成本口径 {#cost}

整机成本约 6500–7000 元是项目目标值；实际成本受电机、电子器件、打印材料、采购渠道和装配方案影响。硬件仓库 README 当前仍将 BOM、装配与标定资料列为待整理事项。

## 许可证 {#license}

主项目采用 Apache License 2.0。各子仓库的第三方组件、数据与许可证以对应仓库的声明为准。
## 参考文献 {#references-001-overview}

1. Origo 项目对应仓库与文档，当前文章页面所列来源。 [来源](https://github.com/ZerothRobot/origo)
