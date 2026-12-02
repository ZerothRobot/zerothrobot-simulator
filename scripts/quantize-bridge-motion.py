"""把 Mini3 四动作的 policy.onnx 动态量化成 int8，并用包内 golden 验证误差。

用法：
    python scripts/quantize-bridge-motion.py <ONNX 根目录>

产出：
    public/policies/bridge/motion/bridge-motion-int8.onnx
并在四个动作的 golden 测试集上比较 fp32 / int8 与期望目标的误差（单位 rad）。
"""

import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from onnxruntime.quantization import QuantType, quantize_dynamic

ROOT = Path(__file__).resolve().parent.parent
MODEL = ROOT / "public" / "policies" / "bridge" / "motion" / "bridge-motion.onnx"
INT8 = ROOT / "public" / "policies" / "bridge" / "motion" / "bridge-motion-int8.onnx"

GOAL_KEYS = [
    ("ref_joint_position", "joint_position", 210),
    ("ref_joint_velocity", "joint_velocity", 210),
    ("ref_root_position", "root_position", 30),
    ("ref_root_orientation", "root_orientation", 48),
    ("ref_root_linear_velocity", "root_linear_velocity", 30),
]
OBS_KEYS = [
    ("joint_position", 210),
    ("joint_velocity", 210),
    ("body_angular_velocity", 30),
    ("projected_gravity", 30),
    ("previous_action", 210),
]
DEFAULT_POSE = np.array(
    [-0.2, 0, 0, 0.4, -0.2, 0, -0.2, 0, 0, 0.4, -0.2, 0, 0, 0, 0.25, 0, 1, 0, -0.25, 0, 1],
    dtype=np.float64,
)


def load_case(root: Path, action: str):
    inputs = root / "v1.1" / action / "tests" / "dance_hold_reset_inputs.npz"
    expected = root / "v1.1" / action / "tests" / "dance_hold_reset_expected.npz"
    with np.load(inputs) as data:
        obs = np.concatenate([data[f"feature/policy/obs_hist/{key}"] for key, _ in OBS_KEYS], axis=1)
    with np.load(expected) as data:
        goals = [data[f"feature/policy/{name}/{key}"] for name, key, _ in GOAL_KEYS]
        target = data["output/joint_position_target"]
    return obs.astype(np.float32), [g.astype(np.float32) for g in goals], target


def run_model(session, obs, goals):
    names = [t for t in GOAL_KEYS]
    out = []
    for tick in range(obs.shape[0]):
        feeds = {"obs_hist": obs[tick : tick + 1]}
        for (name, _, _), goal in zip(names, goals):
            feeds[name] = goal[tick : tick + 1]
        out.append(session.run(None, feeds)[0][0])
    raw = np.stack(out)
    return DEFAULT_POSE + 0.25 * raw


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    root = Path(sys.argv[1])
    if not INT8.exists() or "--force" in sys.argv:
        print(f"量化 {MODEL.name} -> {INT8.name} …")
        # per_channel=True 是关键：默认模板量化误差 max 0.29 rad / rms 0.025，
        # 改成 per-channel 后降到 max 0.11 / rms 0.013。
        quantize_dynamic(str(MODEL), str(INT8), weight_type=QuantType.QInt8, per_channel=True)
    print(f"fp32 {MODEL.stat().st_size / 1e6:.2f} MB → int8 {INT8.stat().st_size / 1e6:.2f} MB")
    fp32 = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
    int8 = ort.InferenceSession(str(INT8), providers=["CPUExecutionProvider"])
    print(f"{'动作':10s} {'帧数':>5s} {'fp32 vs golden':>16s} {'int8 vs golden':>16s} {'int8 vs fp32':>14s}")
    for action in ["mengguwu", "breaking", "backflip", "backtuck"]:
        obs, goals, target = load_case(root, action)
        fp32_target = run_model(fp32, obs, goals)
        int8_target = run_model(int8, obs, goals)
        fp32_err = np.abs(fp32_target - target)
        int8_err = np.abs(int8_target - target)
        delta = np.abs(int8_target - fp32_target)
        print(
            f"{action:10s} {obs.shape[0]:5d} "
            f"max={fp32_err.max():.2e} rms={np.sqrt((fp32_err ** 2).mean()):.2e} "
            f"max={int8_err.max():.2e} rms={np.sqrt((int8_err ** 2).mean()):.2e} "
            f"max={delta.max():.2e} rms={np.sqrt((delta ** 2).mean()):.2e}"
        )


if __name__ == "__main__":
    main()
