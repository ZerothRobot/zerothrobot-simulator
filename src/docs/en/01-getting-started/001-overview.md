---
category: Project Overview / origo
title: Origo Project Overview
h1: A Robot You Can Build Yourself
group: Getting Started
order: 1
source: origo
sourceUrl: https://github.com/ZerothRobot/origo
---

Origo is a fully open-source, 3D-printable humanoid robot project for developers and makers. The robot has **21 degrees of freedom** and uses modular joint modules, with the goal of making real-world humanoid robotics research and practice more accessible.

## Capabilities {#capabilities}

- **Printable:** Structural parts are primarily 3D printed and can be made with common FDM printers.
- **Reproducible:** Project materials cover robot descriptions, hardware, assembly, calibration, and software tools.
- **Trainable:** Two reinforcement-learning backends are provided: mjlab and Isaac Lab.
- **Deployable:** Trained policies can be exported and deployed on the physical robot.
- **Extensible:** Repositories are organized by responsibility, making simulation, retargeting, and deployment components easier to replace.

## Repositories {#repositories}

`origo` contains documentation and repository indexes; `origo-description` is the authoritative robot description; `origo-retarget` handles motion retargeting; the two `origo-rl-*` repositories provide training; `origo-deploy` handles on-robot inference; hardware and appearance resources are maintained in `origo-hardware` and `origo-appearance`.

## Cost Estimate {#cost}

The target cost for a complete robot is approximately CNY 6,500–7,000. Actual costs depend on motors, electronics, printing materials, suppliers, and assembly choices. The hardware repository README still lists the BOM, assembly, and calibration materials as items to be organized.

## License {#license}

The main project uses the Apache License 2.0. Refer to each repository for the licenses covering its third-party components, data, and other materials.
## References {#references-001-overview}

1. Origo repository documentation and source materials for this article. [Source](https://github.com/ZerothRobot/origo)
