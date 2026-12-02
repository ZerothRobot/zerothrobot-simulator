# Copyright (c) 2026-2027 zh
"""
内容：
    从 SuperMimic Origo 评估轨迹中打包短时全身重定向动作样例。
    输出包含根位姿、根速度、21 个关节角及关节速度的 gzip JSON 资源。

用法：
    python scripts/package-supermimic-motions.py --source /path/to/origo_traj_12000.npz --output public/motions/origo/tracking/origo-supermimic-samples.json.gz
"""

import argparse
import gzip
import json
from pathlib import Path

import mujoco
import numpy as np

SAMPLE_CLIPS = (
    ("walk1_subject1", "行走 · Walk"),
    ("dance2_subject3", "舞蹈 · Dance"),
    ("jumps1_subject5", "跳跃 · Jumps"),
    ("fallAndGetUp3_subject1", "跌倒与起身 · Fall and Get Up"),
)
FPS = 50
SECONDS = 12


def rotation_vector(rotation):
    angle = np.arccos(np.clip((np.trace(rotation) - 1) * 0.5, -1.0, 1.0))
    vee = np.array((rotation[2, 1] - rotation[1, 2], rotation[0, 2] - rotation[2, 0], rotation[1, 0] - rotation[0, 1]))
    if angle < 1e-6:
        return vee * 0.5
    return vee * (angle / (2 * np.sin(angle)))


def derivatives(values):
    result = np.zeros_like(values, dtype=np.float32)
    result[1:-1] = (values[2:] - values[:-2]) * (FPS * 0.5)
    result[0] = (values[1] - values[0]) * FPS
    result[-1] = (values[-1] - values[-2]) * FPS
    return result


def main():
    parser = argparse.ArgumentParser(description="打包 Origo SuperMimic 重定向轨迹样例")
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--output", default=Path("public/motions/origo/tracking/origo-supermimic-samples.json.gz"), type=Path)
    parser.add_argument("--seconds", default=SECONDS, type=float)
    args = parser.parse_args()
    source = np.load(args.source)
    names = [str(name) for name in source["names"].tolist()]
    clips = []
    for clip_id, title in SAMPLE_CLIPS:
        if clip_id not in names:
            raise ValueError(f"Missing sample clip: {clip_id}")
        clip_index = names.index(clip_id)
        start = int(source["clip_start"][clip_index])
        length = min(int(source["clip_len"][clip_index]), int(args.seconds * FPS) + 1)
        end = start + length
        root_positions = source["ref_root_p"][start:end].astype(np.float32)
        rotations = source["ref_root_R"][start:end].astype(np.float32)
        joint_positions = source["ref_q"][start:end].astype(np.float32)
        root_velocities = derivatives(root_positions)
        joint_velocities = derivatives(joint_positions)
        root_angular_velocities = np.empty((length, 3), dtype=np.float32)
        for frame in range(length):
            previous, following = max(0, frame - 1), min(length - 1, frame + 1)
            interval = (following - previous) / FPS
            relative = rotations[following] @ rotations[previous].T
            root_angular_velocities[frame] = rotation_vector(relative) / interval
        frames = []
        for frame in range(length):
            quaternion = np.empty(4, dtype=np.float64)
            mujoco.mju_mat2Quat(quaternion, rotations[frame].astype(np.float64).reshape(-1))
            values = np.concatenate((
                root_positions[frame], quaternion.astype(np.float32), root_velocities[frame],
                root_angular_velocities[frame], joint_positions[frame], joint_velocities[frame],
            ))
            frames.extend(np.round(values, 6).tolist())
        clips.append({"id": clip_id, "title": title, "frames": length, "data": frames})
    catalog = {"version": 1, "robot": "origo", "fps": FPS, "frameSize": 55, "source": "origo-supermimic/results/origo_traj_12000.npz", "checkpoint": "logs/origo_main/ckpt_012000.pt", "checkpointIteration": 12000, "clips": clips}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(catalog, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with args.output.open("wb") as stream:
        with gzip.GzipFile(fileobj=stream, mode="wb", compresslevel=9, mtime=0) as compressed:
            compressed.write(payload)
    print(f"Packaged {len(clips)} Origo motion clips to {args.output} ({args.output.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
