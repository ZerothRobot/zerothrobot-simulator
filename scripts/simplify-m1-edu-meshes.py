# Copyright (c) 2026-2027 zh
"""
内容：降低 M1-EDU STL 网格面数，控制浏览器 MuJoCo 模型内存。

用法：
    python scripts/simplify-m1-edu-meshes.py --directory public/robot/m1_edu
"""

import argparse
import struct
from pathlib import Path

import fast_simplification
import numpy as np

STL_TRIANGLE = np.dtype([
    ("normal", "<f4", (3,)),
    ("vertices", "<f4", (3, 3)),
    ("attribute", "<u2"),
])


def simplify_stl(path, reduction):
    source = path.read_bytes()
    triangle_count = struct.unpack_from("<I", source, 80)[0]
    if len(source) != 84 + triangle_count * STL_TRIANGLE.itemsize:
        raise ValueError(f"非二进制 STL 文件：{path}")
    if triangle_count <= 1024:
        print(f"Retained {path.name}: {triangle_count} triangles")
        return
    triangles = np.frombuffer(source, dtype=STL_TRIANGLE, offset=84, count=triangle_count)
    source_vertices = triangles["vertices"].reshape(-1, 3)
    vertices, inverse = np.unique(source_vertices, axis=0, return_inverse=True)
    faces = inverse.reshape(-1, 3).astype(np.int32)
    simplified_vertices, simplified_faces = fast_simplification.simplify(
        vertices, faces, target_reduction=reduction, agg=5.0,
    )
    points = simplified_vertices[simplified_faces].astype(np.float32)
    edges_a = points[:, 1] - points[:, 0]
    edges_b = points[:, 2] - points[:, 0]
    normals = np.cross(edges_a, edges_b)
    lengths = np.linalg.norm(normals, axis=1)
    normals /= np.maximum(lengths[:, None], 1e-12)
    result = np.zeros(len(points), dtype=STL_TRIANGLE)
    result["normal"] = normals
    result["vertices"] = points
    result["attribute"] = 0
    path.write_bytes(source[:80] + struct.pack("<I", len(result)) + result.tobytes())
    print(f"Simplified {path.name}: {triangle_count} -> {len(result)} triangles")


def main():
    parser = argparse.ArgumentParser(description="简化 M1-EDU 浏览器网格")
    parser.add_argument("--directory", default=Path("public/robot/m1_edu"), type=Path)
    parser.add_argument("--reduction", default=0.85, type=float)
    args = parser.parse_args()
    if not 0 < args.reduction < 1:
        raise ValueError("网格简化比例必须在 0 和 1 之间")
    for path in sorted(args.directory.glob("*.STL")):
        simplify_stl(path, args.reduction)


if __name__ == "__main__":
    main()
