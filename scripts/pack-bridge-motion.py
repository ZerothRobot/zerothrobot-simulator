"""把 Mini3 四动作包的 npz 转成仿真器用的 json.gz 动作资产。

用法：
    python scripts/pack-bridge-motion.py <ONNX 根目录> [动作...]

默认读 `<根目录>/v1.1/<动作>/motions/<动作>.npz`，写
`public/motions/bridge/<动作>.json.gz`。字段与 v1.1 契约的 motion_binding 一一对应：
joint_position / joint_velocity / root_position / root_orientation(wxyz) / root_linear_velocity。
"""

import gzip
import json
import sys
from pathlib import Path

import numpy as np

TITLES = {
    "mengguwu": "蒙古舞",
    "breaking": "霹雳舞",
    "backflip": "后空翻",
    "backtuck": "团身后空翻",
}

ROOT = Path(__file__).resolve().parent.parent


def pack(root: Path, action: str) -> Path:
    source = root / "v1.1" / action / "motions" / f"{action}.npz"
    if not source.exists():
        raise SystemExit(f"找不到 {source}")
    with np.load(source) as data:
        payload = {
            "version": 1,
            "robot": "bridge",
            "fps": 50,
            "action": action,
            "title": TITLES.get(action, action),
            "frames": int(data["joint_position"].shape[0]),
            # 量化到 5 位小数：体积小一半，对 21 关节角（rad）完全无影响
            "jointPosition": np.round(data["joint_position"], 5).reshape(-1).tolist(),
            "jointVelocity": np.round(data["joint_velocity"], 5).reshape(-1).tolist(),
            "rootPosition": np.round(data["root_position"], 5).reshape(-1).tolist(),
            "rootOrientation": np.round(data["root_orientation"], 6).reshape(-1).tolist(),
            "rootLinearVelocity": np.round(data["root_linear_velocity"], 5).reshape(-1).tolist(),
        }
    target = ROOT / "public" / "motions" / "bridge" / f"{action}.json.gz"
    target.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    with gzip.open(target, "wb", compresslevel=9) as handle:
        handle.write(raw)
    print(
        f"{action}: frames={payload['frames']} "
        f"raw={len(raw) / 1e6:.2f} MB gz={target.stat().st_size / 1e6:.2f} MB -> {target.relative_to(ROOT)}"
    )
    return target


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    root = Path(sys.argv[1])
    actions = sys.argv[2:] or ["mengguwu", "breaking", "backflip", "backtuck"]
    for action in actions:
        pack(root, action)


if __name__ == "__main__":
    main()
