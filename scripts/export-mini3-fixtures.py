# Copyright (c) 2026-2027 zh
"""
内容：
    把 cuboi-mini3-seed0 ONNX 契约包里的 golden 向量（*.npz）导出为测试用的 JSON。
    浏览器测试无法直接读 npz，因此把 float32 数据按小端序 base64 内嵌。

用法：
    python scripts/export-mini3-fixtures.py \
        --package path/to/cuboi-mini3-seed0/policy-package \
        --output tests/fixtures/mini3
"""

import argparse
import base64
import hashlib
import json
import re
from pathlib import Path

import numpy as np

OBS_PREFIX = "feature/policy/obs_hist/"
GOAL_PREFIX = "feature/policy/goal/"
OUTPUT_PREFIX = "output/"


def encode(array):
    data = np.ascontiguousarray(array, dtype="<f4")
    return {
        "shape": list(data.shape),
        "data": base64.b64encode(data.tobytes()).decode("ascii"),
    }


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_package_name(contract_path):
    """从 onnx_contract.yaml 的 package.name 读取包名，读不到时退回目录名。"""
    in_package = False
    for line in contract_path.read_text(encoding="utf-8").splitlines():
        if line.startswith("package:"):
            in_package = True
            continue
        if not in_package:
            continue
        if not line.strip():
            continue
        if not line.startswith((" ", "\t")):
            break
        if line.strip().startswith("name:"):
            return line.split(":", 1)[1].strip().strip("'\"")
    return contract_path.parent.name


def read_tolerances(contract_path):
    """从 onnx_contract.yaml 的 tests[].tolerance 解析每个用例的容差。"""
    tolerances = {}
    current = None
    in_tolerance = False
    for line in contract_path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        match = re.match(r"^- id:\s*(\S+)\s*$", stripped)
        if match:
            current = match.group(1).strip("'\"")
            in_tolerance = False
            continue
        if stripped.startswith("tolerance:"):
            in_tolerance = current is not None
            continue
        if in_tolerance and stripped.startswith(("absolute:", "relative:")):
            key, value = stripped.split(":", 1)
            tolerances.setdefault(current, {})[key] = float(value.strip().strip("'\""))
            continue
        if stripped and not line.startswith((" ", "\t", "-")):
            in_tolerance = False
    return tolerances


def convert(npz_path):
    obs, goal, expected = {}, {}, {}
    with np.load(npz_path) as archive:
        for key in archive.files:
            array = archive[key]
            if key.startswith(OBS_PREFIX):
                obs[key[len(OBS_PREFIX):]] = array
            elif key.startswith(GOAL_PREFIX):
                goal[key[len(GOAL_PREFIX):]] = array
            elif key.startswith(OUTPUT_PREFIX):
                expected[key[len(OUTPUT_PREFIX):]] = array
            else:
                raise ValueError(f"未预期的向量键：{key}")
    groups = ((obs, "obs"), (goal, "goal"), (expected, "expected"))
    lengths = [array.shape[0] for group, _ in groups for array in group.values()]
    if not lengths:
        raise ValueError(f"{npz_path.name} 里没有任何可用的向量")
    ticks = lengths[0]
    for group, name in groups:
        for key, array in group.items():
            if array.shape[0] != ticks:
                raise ValueError(f"{name}/{key} 的 tick 数与输出不一致")
    return ticks, obs, goal, expected


def main():
    parser = argparse.ArgumentParser(description="导出 Mini3 契约 golden 向量为 JSON")
    parser.add_argument("--package", required=True, type=Path, help="policy-package 目录")
    parser.add_argument("--output", required=True, type=Path, help="输出目录")
    args = parser.parse_args()

    tests = args.package / "tests"
    cases = sorted(path for path in tests.glob("*_inputs.npz"))
    if not cases:
        raise SystemExit(f"在 {tests} 下没有找到 *_inputs.npz")

    contract_path = args.package / "onnx_contract.yaml"
    policy_path = args.package / "policy.onnx"
    args.output.mkdir(parents=True, exist_ok=True)
    tolerances = read_tolerances(contract_path)

    manifest = {
        "dtype": "float32-le",
        "encoding": "base64",
        "contract": "robot-policy-onnx",
        "package": read_package_name(contract_path),
        "policy_sha256": sha256_file(policy_path),
        "contract_sha256": sha256_file(contract_path),
        "cases": [],
    }

    for inputs_path in cases:
        case = inputs_path.name[: -len("_inputs.npz")]
        expected_path = tests / f"{case}_expected.npz"
        if not expected_path.exists():
            raise SystemExit(f"缺少期望向量：{expected_path}")
        ticks, obs, goal, _ = convert(inputs_path)
        expected_ticks, _, _, expected_values = convert(expected_path)
        if expected_ticks != ticks:
            raise SystemExit(f"{case} 的输入与期望 tick 数不一致：{ticks} vs {expected_ticks}")
        if not obs or not goal or not expected_values:
            raise SystemExit(f"{case} 缺少 obs / goal / expected 向量")
        payload = {
            "case": case,
            "ticks": ticks,
            "tolerance": tolerances.get(case, {}),
            "obs": {key: encode(value) for key, value in obs.items()},
            "goal": {key: encode(value) for key, value in goal.items()},
            "expected": {key: encode(value) for key, value in expected_values.items()},
        }
        target = args.output / f"{case}.json"
        target.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        manifest["cases"].append(
            {"id": case, "ticks": ticks, "file": target.name, "bytes": target.stat().st_size}
        )
        print(f"{case}: {ticks} ticks -> {target.name} ({target.stat().st_size} bytes)")

    (args.output / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"policy sha256 = {manifest['policy_sha256']}")


if __name__ == "__main__":
    main()
