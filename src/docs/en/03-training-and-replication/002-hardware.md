---
category: Hardware and Replication / origo-hardware
title: Printing, Sourcing, and Assembly
h1: Hardware and Replication
group: Training and Replication
order: 6
source: origo-hardware
sourceUrl: https://github.com/ZerothRobot/origo-hardware
---

`origo-hardware` manages Origo mechanical and electrical design, PCBs, wiring, and the BOM, with the goal of enabling users to reproduce the robot through 3D printing and publicly available components.

## Directory Responsibilities {#structure}

Mechanical structural parts belong in the hardware repository. Covers, face panels, and decorative parts belong in `origo-appearance`. Joint-module and motor-interface materials are in their corresponding directories in the hardware repository.

## Printability Labels {#printability}

- `printable`: Verified for FDM printing, with recommended settings.
- `cnc`: Requires machining.
- `display-only`: Intended for static display only.

## Key Interfaces {#interfaces}

Mechanical and electrical designs must remain consistent with `origo-description`, including joint zero positions, rotation directions, joint limits, link lengths, and centers of mass. Mechanical changes that affect kinematic parameters must also update the robot description.

## Materials Status {#status}

`origo-hardware/README.md` lists the first printable structural parts, BOM, electrical schematics and wiring diagrams, and assembly and calibration guides as pending. The repository currently contains some CAD and motor-module materials. Check the status and applicable version of each file before replication.
## References {#references-002-hardware}

1. Origo repository documentation and source materials for this article. [Source](https://github.com/ZerothRobot/origo-hardware)
