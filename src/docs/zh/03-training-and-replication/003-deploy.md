---
category: 实机部署 / origo-deploy
title: 把策略运行到真实机器人
h1: 实机部署
group: 训练与复刻
order: 7
source: origo-deploy
sourceUrl: https://github.com/ZerothRobot/origo-deploy
---

`origo-deploy` 是 Origo 的部署框架，包含控制程序源码、任务声明、配置、构建脚本和启动检查。

## 构建 {#build}

主机环境要求 ONNX Runtime、CMake 3.16 以上和 g++ 11 以上。控制板可以原生构建，也可以通过 aarch64 工具链交叉编译。

```bash
cmake -S . -B build/host -DORIGO_ORT_DIR=/path/to/onnxruntime
cmake --build build/host -j
```

## 运行 {#run}

```bash
build/host/origo_operator --config config/task/speech_ft3.conf --check
build/host/origo_operator --config config/task/speech_ft3.conf
```

## 运行保护 {#safety}

启动检查覆盖配置完整性、任务资产、会话独占、输出目录和参数范围；运行时包含姿态安全边界、电流限幅、反馈新鲜度、入场姿态门和异常降级。
## 参考文献 {#references-003-deploy}

1. Origo 项目对应仓库与文档，当前文章页面所列来源。 [来源](https://github.com/ZerothRobot/origo-deploy)
