#!/usr/bin/env python3
"""Rebuild visual-only outer shells; never modify source STL or physics assets.

Example:
    python scripts/repair-visual-meshes.py --robot bridge \
        --meshes waist_yaw_link.STL --target-faces 80000

Dependencies are listed in scripts/requirements-visual-mesh.txt. The command writes
public/robot/<robot>/visual/*.STL; pack-meshes.mjs uses those copies without another
simplification pass. Reports go to .screenshots/visual-mesh-repair/<robot>.json.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import pymeshlab
import trimesh

ROOT = Path(__file__).resolve().parents[1]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--robot", required=True, help="Robot directory under public/robot")
    parser.add_argument("--meshes", required=True, help="Comma-separated STL filenames")
    parser.add_argument("--pitch-mm", type=float, default=0.75, help="Outer-shell voxel pitch")
    parser.add_argument(
        "--target-faces",
        default="40000,80000",
        help="Comma-separated decimation targets, one value per mesh or one shared value",
    )
    args = parser.parse_args()
    if not args.robot.replace("-", "").replace("_", "").isalnum():
        parser.error("--robot must be a simple directory name")
    args.meshes = args.meshes.split(",")
    if any(not Path(name).name == name or not name.lower().endswith(".stl") for name in args.meshes):
        parser.error("--meshes must contain simple STL filenames")
    args.target_faces = [int(value) for value in args.target_faces.split(",")]
    if len(args.target_faces) == 1:
        args.target_faces *= len(args.meshes)
    if len(args.target_faces) != len(args.meshes) or min(args.target_faces) < 2000:
        parser.error("--target-faces needs one value per mesh (minimum 2000)")
    if not 0.1 <= args.pitch_mm <= 2:
        parser.error("--pitch-mm must be between 0.1 and 2")
    return args


def extents(mesh: pymeshlab.Mesh) -> list[float]:
    box = mesh.bounding_box()
    return [box.dim_x(), box.dim_y(), box.dim_z()]


def repair(source: Path, target: Path, pitch_mm: float, target_faces: int) -> dict:
    mesh = trimesh.load_mesh(source, process=True)
    before = {"vertices": len(mesh.vertices), "faces": len(mesh.faces), "extents": mesh.extents.tolist()}

    # Filling the voxel occupancy removes internal shells and non-manifold overlaps.
    # marching_cubes returns voxel coordinates, so transform it back to source units.
    voxels = mesh.voxelized(pitch_mm / 1000).fill()
    outer = voxels.marching_cubes
    outer.process(validate=True)
    components = outer.split(only_watertight=False)
    if len(components) > 1:
        outer = max(components, key=lambda item: len(item.faces))
    outer.apply_transform(voxels.transform)

    ms = pymeshlab.MeshSet()
    ms.add_mesh(pymeshlab.Mesh(outer.vertices, outer.faces))
    ms.meshing_decimation_quadric_edge_collapse(
        targetfacenum=target_faces,
        preservenormal=True,
        preservetopology=True,
        planarquadric=True,
    )
    # Two scales of Taubin smoothing: light shape settling, then voxel ripple removal.
    ms.apply_coord_taubin_smoothing(lambda_=0.18, mu=-0.183, stepsmoothnum=3)
    ms.apply_coord_taubin_smoothing(lambda_=0.35, mu=-0.36, stepsmoothnum=20)
    target.parent.mkdir(parents=True, exist_ok=True)
    ms.save_current_mesh(str(target), binary=True)
    return {
        "source": source.relative_to(ROOT).as_posix(),
        "output": target.relative_to(ROOT).as_posix(),
        "before": before,
        "after": {
            "vertices": ms.current_mesh().vertex_number(),
            "faces": ms.current_mesh().face_number(),
            "extents": extents(ms.current_mesh()),
        },
        "pitchMm": pitch_mm,
        "targetFaces": target_faces,
        "componentsBeforeSelection": len(components),
    }



def main() -> None:
    args = parse_args()
    report = {"robot": args.robot, "meshes": []}
    for name, target_faces in zip(args.meshes, args.target_faces):
        visual_copy = ROOT / "public" / "robot" / args.robot / "visual" / name
        item = repair(
            ROOT / "public" / "robot" / args.robot / name,
            visual_copy,
            args.pitch_mm,
            target_faces,
        )
        report["meshes"].append(item)
        print(json.dumps(item, ensure_ascii=False))
    output = ROOT / ".screenshots" / "visual-mesh-repair" / f"{args.robot}.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
