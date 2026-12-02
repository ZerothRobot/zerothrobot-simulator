---
category: 硬件与复刻 / origo-hardware
title: 打印、采购与装配
h1: 硬件与复刻
group: 训练与复刻
order: 6
source: origo-hardware
sourceUrl: https://github.com/ZerothRobot/origo-hardware
---

`origo-hardware` 管理 Origo 的机械结构、电气、PCB、线束和 BOM，目标是让使用者通过 3D 打印与公开采购复刻整机。

## 目录职责 {#structure}

机械结构件属于硬件仓库；外壳、面罩和装饰件属于 `origo-appearance`；关节模组和电机接口资料位于硬件仓库中的对应目录。

## 可打印性标注 {#printability}

- `printable`：已验证可 FDM 打印，并附推荐参数。
- `cnc`：需要机加工。
- `display-only`：仅用于静态展示。

## 关键接口 {#interfaces}

机械和电气设计必须与 `origo-description` 保持一致，包括关节零位、旋转方向、关节限位、连杆长度和质心。任何改变运动学参数的机械改动，都需要同步更新机器人描述。

## 资料状态 {#status}

`origo-hardware/README.md` 将首批可打印结构件、BOM、电气原理图与线束图、装配与标定指南列为待完成事项。仓库当前包含部分 CAD 与电机模组资料，复刻前请逐项确认文件状态和适用版本。
## 参考文献 {#references-002-hardware}

1. Origo 项目对应仓库与文档，当前文章页面所列来源。 [来源](https://github.com/ZerothRobot/origo-hardware)
