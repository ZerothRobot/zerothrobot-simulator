---
category: 系统架构 / origo
title: 仓库划分与数据流
h1: 系统架构
group: 开始使用
order: 2
source: origo/docs/architecture.md
sourceUrl: https://github.com/ZerothRobot/origo/blob/main/docs/architecture.md
---

Origo 按职责拆分为多个平级仓库。项目不提供统一命令入口，各命令应在对应子仓库目录内执行。

## 权威机器人描述 {#description}

`origo-description` 提供 URDF、MJCF、USD、网格、关节定义和执行器参数。其他消费方以它的关节顺序、限位、旋转轴和执行器取值为准。

## 数据流 {#data-flow}

人体动作源或源机器人动作首先进入 `origo-retarget`，转换为 Origo 关节轨迹；轨迹进入 mjlab 或 Isaac Lab 训练后端，生成策略 checkpoint；策略再导出为部署格式，由 `origo-deploy` 在实机上运行。

## 仓库边界 {#repositories}

`origo-hardware` 管理机械、电气、PCB 和 BOM；`origo-appearance` 管理外壳和 DIY 工具；`origo-navigation` 管理导航扩展示例；`origo-pipeline` 管理跨仓库流程、打包和分发。
## 参考文献 {#references-002-architecture}

1. Origo 项目对应仓库与文档，当前文章页面所列来源。 [来源](https://github.com/ZerothRobot/origo/blob/main/docs/architecture.md)
