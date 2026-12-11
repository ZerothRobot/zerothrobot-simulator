"""把 M1-EDU 动作跟踪的 policy.onnx 动态量化成 int8，并用参考动作包验证误差。

用法：
    python scripts/quantize-m1-tracking.py [--force]

产出：
    public/policies/m1_edu/tracking/policy-int8.onnx
并在 public/motions/m1/ 的全部参考动作上比较 fp32 / int8 的输出偏差
（换算成关节目标角，单位 rad；目标 = 训练默认角 + 0.5 × action）。

观测 / 参考按 src/simulator/m1-tracking.js 的契约拼装：
    观测单帧 60 = 关节位置(18，相对训练默认角) + 关节速度(18) + 机身角速度(3)
                  + 重力投影(3) + 上一拍动作(18)；10 帧按块优先（块起点 0/180/360/390/420）。
    参考 46 = 关节位置(18) + 关节速度(18) + 重力(3) + 角速度(3) + 偏航系线速度(3) + 机身高度(1)；
             10 帧按帧优先，取 tick+1 … tick+10，越界保持末帧。
    这里用参考帧本身当观测（机器人正好在参考上），上一拍动作取参考关节位置 / 0.5。
"""

import gzip
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from onnxruntime.quantization import QuantType, quantize_dynamic

ROOT = Path(__file__).resolve().parent.parent
MODEL = ROOT / "public" / "policies" / "m1_edu" / "tracking" / "policy.onnx"
INT8 = ROOT / "public" / "policies" / "m1_edu" / "tracking" / "policy-int8.onnx"
MOTION_DIR = ROOT / "public" / "motions" / "m1"

OBS_BLOCKS = [(0, 18), (18, 18), (36, 3), (39, 3), (42, 18)]  # 单帧内的起点与宽度
OBS_BLOCK_START = [0, 180, 360, 390, 420]  # 块优先历史里的块起点
GOAL_FRAME = 46
HISTORY = 10
FUTURE = 10
ACTION_SCALE = 0.5
# 观测各块取参考帧的哪一段（关节位置 / 关节速度 / 角速度 / 重力 / 上一拍动作）。
OBS_FROM_GOAL = [(0, 18), (18, 18), (39, 3), (36, 3), None]


def load_clip(path: Path):
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        data = json.load(handle)
    goal = np.asarray(data["goal"], dtype=np.float32).reshape(data["frames"], GOAL_FRAME)
    return data["frames"], goal


def observation(goal: np.ndarray, tick: int) -> np.ndarray:
    out = np.zeros((HISTORY, 60), dtype=np.float32)
    for step in range(HISTORY):
        frame = goal[max(0, tick - (HISTORY - 1 - step))]
        for (start, size), source in zip(OBS_BLOCKS, OBS_FROM_GOAL):
            if source is None:
                out[step, start : start + size] = frame[0:18] / ACTION_SCALE
            else:
                out[step, start : start + size] = frame[source[0] : source[0] + source[1]]
    history = np.zeros(600, dtype=np.float32)
    for (start, size), block_start in zip(OBS_BLOCKS, OBS_BLOCK_START):
        for step in range(HISTORY):
            history[block_start + step * size : block_start + (step + 1) * size] = out[step, start : start + size]
    return history


def goal_window(goal: np.ndarray, tick: int) -> np.ndarray:
    frames = goal.shape[0]
    index = [min(frames - 1, tick + 1 + step) for step in range(FUTURE)]
    return goal[index].reshape(-1)


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if not INT8.exists() or "--force" in sys.argv:
        print(f"量化 {MODEL.name} -> {INT8.name} …")
        # per_channel=True：与 Bridge / Origo 的 int8 图同一做法（默认模板量化误差会大一倍左右）。
        quantize_dynamic(str(MODEL), str(INT8), weight_type=QuantType.QInt8, per_channel=True)
    print(f"fp32 {MODEL.stat().st_size / 1e6:.2f} MB → int8 {INT8.stat().st_size / 1e6:.2f} MB")

    fp32 = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
    int8 = ort.InferenceSession(str(INT8), providers=["CPUExecutionProvider"])
    for name, session in (("fp32", fp32), ("int8", int8)):
        inputs = [(item.name, item.shape) for item in session.get_inputs()]
        outputs = [(item.name, item.shape) for item in session.get_outputs()]
        print(f"{name} 输入 {inputs} 输出 {outputs}")

    clips = sorted(MOTION_DIR.glob("*.json.gz"))
    print(f"{'动作':34s} {'采样':>5s} {'fp32 残差 rms':>14s} {'int8 vs fp32 max':>17s} {'rms':>10s}")
    total_delta = []
    total_residual = []
    for path in clips:
        frames, goal = load_clip(path)
        ticks = list(range(0, frames, 5))
        delta = []
        residual = []
        for tick in ticks:
            feeds = {
                "obs_hist": observation(goal, tick)[None, :],
                "goal": goal_window(goal, tick)[None, :],
            }
            a32 = fp32.run(None, feeds)[0][0]
            a8 = int8.run(None, feeds)[0][0]
            delta.append(ACTION_SCALE * (a8 - a32))
            # 策略输出与参考下一帧关节位置的残差（工作点是否正常）。
            residual.append(ACTION_SCALE * a32 - goal[min(frames - 1, tick + 1), 0:18])
        delta = np.concatenate(delta)
        residual = np.concatenate(residual)
        total_delta.append(delta)
        total_residual.append(residual)
        print(
            f"{path.name[:-8]:34s} {len(ticks):5d} "
            f"{np.sqrt((residual ** 2).mean()):14.4f} "
            f"{np.abs(delta).max():17.4f} {np.sqrt((delta ** 2).mean()):10.4f}"
        )
    delta = np.concatenate(total_delta)
    residual = np.concatenate(total_residual)
    print(
        f"{'合计':34s} {len(delta) // 18:5d} "
        f"{np.sqrt((residual ** 2).mean()):14.4f} "
        f"{np.abs(delta).max():17.4f} {np.sqrt((delta ** 2).mean()):10.4f}"
    )
    print(f"（fp32 残差 = 0.5×action − 参考下一帧关节角；int8 偏差单位 rad，0.0175 rad ≈ 1°）")


if __name__ == "__main__":
    main()
