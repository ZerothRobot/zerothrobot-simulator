---
category: Physical Robot Deployment / origo-deploy
title: Running Policies on the Physical Robot
h1: Deployment
group: Training and Replication
order: 7
source: origo-deploy
sourceUrl: https://github.com/ZerothRobot/origo-deploy
---

`origo-deploy` is Origo's deployment framework. It includes controller source code, task declarations, configuration, build scripts, and startup checks.

## Build {#build}

The host environment requires ONNX Runtime, CMake 3.16 or later, and g++ 11 or later. The control board can be built natively or cross-compiled with an aarch64 toolchain.

```bash
cmake -S . -B build/host -DORIGO_ORT_DIR=/path/to/onnxruntime
cmake --build build/host -j
```

## Run {#run}

```bash
build/host/origo_operator --config config/task/speech_ft3.conf --check
build/host/origo_operator --config config/task/speech_ft3.conf
```

## Runtime Safeguards {#safety}

Startup checks cover configuration integrity, task assets, exclusive session access, output directories, and parameter ranges. Runtime safeguards include posture safety bounds, current limiting, feedback freshness checks, an entry-pose gate, and fault fallback behavior.
## References {#references-003-deploy}

1. Origo repository documentation and source materials for this article. [Source](https://github.com/ZerothRobot/origo-deploy)
