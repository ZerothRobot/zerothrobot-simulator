# Copyright (c) 2026-2027 zh
"""
内容：
    从 Origo SuperMimic 检查点导出浏览器推理用 ONNX 策略。
    保留训练得到的观测与目标归一化统计量。

用法：
    python scripts/export-supermimic-policy.py --checkpoint /path/to/ckpt_012000.pt --output public/policies/origo/tracking/origo-supermimic.onnx
"""

import argparse
from pathlib import Path

import onnx
import torch
from torch import nn


def mlp(input_size, hidden_sizes, output_size):
    layers = []
    sizes = [input_size, *hidden_sizes, output_size]
    for index in range(len(sizes) - 1):
        layers.append(nn.Linear(sizes[index], sizes[index + 1]))
        if index < len(sizes) - 2:
            layers.append(nn.ELU())
    return nn.Sequential(*layers)


class RunningNorm(nn.Module):
    def __init__(self, size):
        super().__init__()
        self.register_buffer("mean", torch.zeros(size))
        self.register_buffer("var", torch.ones(size))
        self.register_buffer("count", torch.zeros(()))

    def forward(self, value):
        return (value - self.mean) / torch.sqrt(self.var + 1e-4)


class SuperMimicPolicy(nn.Module):
    def __init__(self, obs_dim, goal_dim, hist, joints):
        super().__init__()
        self.enc = mlp(goal_dim, [2048, 1024, 512, 256], 32)
        self.dec = mlp(32 + obs_dim * hist, [2048, 1024, 512, 256], joints)
        self.obs_norm = RunningNorm(obs_dim)
        self.goal_norm = RunningNorm(goal_dim)

    def forward(self, observation_history, motion_goal):
        latent = torch.tanh(self.enc(self.goal_norm(motion_goal)))
        normalized_history = self.obs_norm(observation_history).flatten(1)
        return self.dec(torch.cat((latent, normalized_history), dim=1))


def main():
    parser = argparse.ArgumentParser(description="导出 Origo SuperMimic ONNX 策略")
    parser.add_argument("--checkpoint", required=True, type=Path)
    parser.add_argument("--output", default=Path("public/policies/origo/tracking/origo-supermimic.onnx"), type=Path)
    args = parser.parse_args()
    checkpoint = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    training = checkpoint.get("args", {})
    if training.get("robot") != "origo":
        raise ValueError("检查点不是 Origo 策略")
    joints, history, goal_frames = 21, int(training.get("hist", 10)), int(training.get("goal_frames", 10))
    obs_dim, goal_frame_dim = 3 * joints + 12, 2 * joints + 15
    model = SuperMimicPolicy(obs_dim, goal_frame_dim * goal_frames, history, joints)
    model.load_state_dict(checkpoint["pi"], strict=True)
    model.eval()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    sample_history = torch.zeros(1, history, obs_dim)
    sample_goal = torch.zeros(1, goal_frame_dim * goal_frames)
    with torch.inference_mode():
        torch.onnx.export(
            model,
            (sample_history, sample_goal),
            args.output,
            input_names=["observation_history", "motion_goal"],
            output_names=["action"],
            opset_version=17,
            dynamo=False,
        )
    graph = onnx.load(args.output)
    onnx.checker.check_model(graph)
    properties = {
        "robot": "origo",
        "checkpoint_iteration": str(checkpoint["iteration"]),
        "observation_history": f"{history}x{obs_dim}",
        "motion_goal": f"{goal_frames}x{goal_frame_dim}",
        "action": str(joints),
    }
    for key, value in properties.items():
        entry = graph.metadata_props.add()
        entry.key, entry.value = key, value
    onnx.save(graph, args.output)
    print(f"Exported Origo policy iteration {checkpoint['iteration']} to {args.output}")
    print(f"Inputs: observation_history=[1,{history},{obs_dim}], motion_goal=[1,{goal_frames * goal_frame_dim}]; action=[1,{joints}]")


if __name__ == "__main__":
    main()
