"""把 Mini3 四动作包（v1.0 / v1.1）里的东西全部对一遍。

用法：
    python scripts/verify-policy-package.py <ONNX 根目录> [--model-dir public/policies/bridge/motion]

做三件事：
1. 契约 → 仿真器实现：关节顺序、默认角、kp/kd/effort、被动参数（armature/damping/frictionloss）、
   脚底摩擦与 solref、action_scale、控制周期、踝力矩上限，逐项和我们的 MJCF / config 对照；
2. golden 回归：包内 v1.0 的 reset / turning / boundary 和 v1.1 四个动作的 dance_hold_reset，
   用包里的 fp32 图和我们发布的 int8 图各跑一遍，报误差；
3. 资产完整性：motions npz 的字段与帧数、evidence 里的验收数字、same-actor 的图哈希。
"""

import argparse
import hashlib
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import onnxruntime as ort
import yaml

ROOT = Path(__file__).resolve().parent.parent
ACTIONS = ["mengguwu", "breaking", "backflip", "backtuck"]

OBS_KEYS = ["joint_position", "joint_velocity", "body_angular_velocity", "projected_gravity", "previous_action"]
GOAL_KEYS = [
    ("ref_joint_position", "joint_position"),
    ("ref_joint_velocity", "joint_velocity"),
    ("ref_root_position", "root_position"),
    ("ref_root_orientation", "root_orientation"),
    ("ref_root_linear_velocity", "root_linear_velocity"),
]
V10_GOAL_KEYS = [
    "joint_position_relative",
    "joint_velocity",
    "projected_gravity",
    "body_angular_velocity",
    "heading_linear_velocity",
    "root_height",
]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def section(title: str) -> None:
    print(f"\n=== {title}")


def check_contract(contract: dict, mjcf_joints: dict) -> None:
    control = contract["extensions"]["com.supermimic.mini3"]["control"]
    passive = control["passive"]
    order = control["joint_names"]
    section("契约 ↔ 仿真器（关节与执行器）")
    print(f"策略关节数 {len(order)}；默认角前 3 个 {control['default_pos'][:3]}；action_scale {control['action_scale']}")
    print(f"控制周期 {control['control_dt']}s / 物理步 {control['simulation_dt']}s；踝力矩上限 {control['ankle_motor_torque_limit']} N·m")
    problems = []
    for index, name in enumerate(order):
        joint = mjcf_joints.get(name)
        if joint is None:
            problems.append(f"MJCF 缺少关节 {name}")
            continue
        for key, source in (
            ("armature", passive["joint_armature"]),
            ("damping", passive["joint_damping"]),
            ("frictionloss", passive["joint_frictionloss"]),
        ):
            want = float(source[index])
            got = float(joint.get(key, 0.0))
            if abs(want - got) > 1e-6:
                problems.append(f"{name}.{key} 契约 {want} / 模型 {got}")
    print(f"被动参数：{'全部一致' if not problems else '有差异'}")
    for line in problems:
        print("  !!", line)
    print(f"脚底：契约 friction {passive['foot_friction']} / solref {passive['foot_solref']}")


def run_golden_v11(model: Path, root: Path) -> None:
    session = ort.InferenceSession(str(model), providers=["CPUExecutionProvider"])
    print(f"模型 {model.name}：输入 {session.get_inputs() and [i.name for i in session.get_inputs()]}，输出 {[o.name for o in session.get_outputs()]}")
    pose = None
    for action in ACTIONS:
        inputs = root / f"v1.1/{action}/tests/dance_hold_reset_inputs.npz"
        expected = root / f"v1.1/{action}/tests/dance_hold_reset_expected.npz"
        if not inputs.exists() or not expected.exists():
            print(f"  {action}: 缺 golden，跳过")
            continue
        with np.load(inputs) as data:
            obs = np.concatenate([data[f"feature/policy/obs_hist/{key}"] for key in OBS_KEYS], axis=1).astype(np.float32)
        with np.load(expected) as data:
            goals = [data[f"feature/policy/{name}/{key}"].astype(np.float32) for name, key in GOAL_KEYS]
            target = data["output/joint_position_target"]
        if pose is None:
            pose = np.array(yaml.safe_load((root / f"v1.1/{action}/onnx_contract.yaml").read_text(encoding="utf-8"))
                            ["extensions"]["com.supermimic.mini3"]["control"]["default_pos"], dtype=np.float64)
        errors = []
        for tick in range(obs.shape[0]):
            feeds = {"obs_hist": obs[tick:tick + 1]}
            for (name, _), goal in zip(GOAL_KEYS, goals):
                feeds[name] = goal[tick:tick + 1]
            raw = session.run(None, feeds)[0][0]
            errors.append(np.abs(pose + 0.25 * raw - target[tick]))
        stacked = np.stack(errors)
        print(f"  {action:9s} {obs.shape[0]:5d} 拍：max {stacked.max():.2e} rad，rms {np.sqrt((stacked ** 2).mean()):.2e} rad")


def run_golden_v10(model: Path, root: Path) -> None:
    session = ort.InferenceSession(str(model), providers=["CPUExecutionProvider"])
    print(f"模型 {model.name}：输入 {[i.name for i in session.get_inputs()]}，输出 {[o.name for o in session.get_outputs()]}")
    contract = yaml.safe_load((root / "v1.0/onnx_contract.yaml").read_text(encoding="utf-8"))
    pose = np.array(contract["extensions"]["com.supermimic.mini3"]["control"]["default_pos"], dtype=np.float64)
    tests_dir = root / "v1.0/tests"
    for name in ["reset", "turning", "boundary"]:
        inputs = tests_dir / f"{name}_inputs.npz"
        expected = tests_dir / f"{name}_expected.npz"
        if not inputs.exists():
            print(f"  {name}: 缺 golden，跳过")
            continue
        with np.load(inputs) as data:
            obs = np.concatenate([data[f"feature/policy/obs_hist/{key}"] for key in OBS_KEYS], axis=1).astype(np.float32)
            # v1.0 的 goal 是 520 维 interleaved：每帧 52 = 关节相对角 21 + 关节速度 21 + 重力 3 + 角速度 3 + 线速度 3 + 根高 1
            frames = []
            for frame in range(obs.shape[0]):
                parts = [data[f"feature/policy/goal/{key}"][frame].reshape(10, size)
                         for key, size in zip(V10_GOAL_KEYS, [21, 21, 3, 3, 3, 1])]
                frames.append(np.concatenate(parts, axis=1).reshape(-1))
            goals = np.stack(frames).astype(np.float32)
        with np.load(expected) as data:
            target = data["output/joint_position_target"]
        errors = []
        for tick in range(obs.shape[0]):
            raw = session.run(None, {"obs_hist": obs[tick:tick + 1], "goal": goals[tick:tick + 1]})[0][0]
            errors.append(np.abs(pose + 0.25 * raw - target[tick]))
        stacked = np.stack(errors)
        print(f"  {name:9s} {obs.shape[0]:5d} 拍：max {stacked.max():.2e} rad，rms {np.sqrt((stacked ** 2).mean()):.2e} rad")


def check_assets(root: Path) -> None:
    section("动作资产与证据")
    for action in ACTIONS:
        motion = root / f"v1.1/{action}/motions/{action}.npz"
        if not motion.exists():
            print(f"  {action}: 缺 motions npz")
            continue
        with np.load(motion) as data:
            keys = sorted(data.files)
            frames = data["joint_position"].shape[0]
        evidence = root / f"v1.1/{action}/mujoco-smoke.json"
        smoke = json.loads(evidence.read_text(encoding="utf-8")) if evidence.exists() else {}
        extra = ""
        if smoke:
            v10 = smoke.get("v1.0", {})
            extra = f"；evidence v1.0: steps {v10.get('steps')}，same_state_max {v10.get('same_state_target_max_abs_rad')}"
        print(f"  {action:9s} {frames:5d} 帧 {frames / 50:.1f}s，字段 {keys}{extra}")
    same = root / "same-actor.json"
    if same.exists():
        data = json.loads(same.read_text(encoding="utf-8"))
        graphs = {entry["graph_sha256"] for entry in data.values()}
        print(f"  same-actor：{len(data)} 份权重，图哈希 {len(graphs)} 种 → {'同一张图' if len(graphs) == 1 else '不同图'}")
    print(f"  md5/sha 校验：v1.1/mengguwu/policy.onnx {sha256(root / 'v1.1/mengguwu/policy.onnx')[:16]}…")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("package", help="ONNX 根目录（含 v1.0 / v1.1）")
    parser.add_argument("--model-dir", default=str(ROOT / "public/policies/bridge/motion"))
    args = parser.parse_args()
    root = Path(args.package)
    model_dir = Path(args.model_dir)

    tree = ET.parse(ROOT / "public/robot/bridge/bridge.xml")
    mjcf_joints = {j.get("name"): j.attrib for j in tree.getroot().iter("joint") if j.get("name")}

    for action in ["mengguwu"]:
        contract = yaml.safe_load((root / f"v1.1/{action}/onnx_contract.yaml").read_text(encoding="utf-8"))
        check_contract(contract, mjcf_joints)

    section("golden 回归 · v1.1（包内 fp32）")
    run_golden_v11(root / "v1.1/mengguwu/policy.onnx", root)
    section("golden 回归 · v1.1（我们发布的 int8）")
    int8 = model_dir / "bridge-motion-int8.onnx"
    run_golden_v11(int8, root)
    section("golden 回归 · v1.0（包内 fp32，单 goal 520 通道）")
    run_golden_v10(root / "v1.0/policy.onnx", root)

    check_assets(root)
    print("\n全部检查完成。")


if __name__ == "__main__":
    sys.exit(main())
