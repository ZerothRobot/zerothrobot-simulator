---
category: System Architecture / origo
title: Repository Boundaries and Data Flow
h1: System Architecture
group: Getting Started
order: 2
source: origo/docs/architecture.md
sourceUrl: https://github.com/ZerothRobot/origo/blob/main/docs/architecture.md
---

Origo is split into peer repositories by responsibility. The project has no unified command entry point; run each command from its corresponding repository directory.

## Authoritative Robot Description {#description}

`origo-description` provides the URDF, MJCF, USD, meshes, joint definitions, and actuator parameters. Other components should follow its joint order, limits, rotation axes, and actuator values.

## Data Flow {#data-flow}

Human motion or source-robot motion is first processed by `origo-retarget` into Origo joint trajectories. Those trajectories are used by the mjlab or Isaac Lab training backend to produce policy checkpoints. Policies are then exported to a deployment format and run on the physical robot by `origo-deploy`.

## Repository Boundaries {#repositories}

`origo-hardware` manages mechanical and electrical design, PCBs, and the BOM; `origo-appearance` manages covers and DIY tools; `origo-navigation` contains navigation examples; `origo-pipeline` manages cross-repository workflows, packaging, and distribution.
## References {#references-002-architecture}

1. Origo repository documentation and source materials for this article. [Source](https://github.com/ZerothRobot/origo/blob/main/docs/architecture.md)
