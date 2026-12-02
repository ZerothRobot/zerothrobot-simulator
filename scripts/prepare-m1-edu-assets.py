# Copyright (c) 2026-2027 zh
"""
内容：将 M1-EDU URDF 与网格转换为网页仿真器使用的浮动基座 MuJoCo 模型。

用法：
    python scripts/prepare-m1-edu-assets.py \
        --urdf /path/to/mini1_0/urdf/mini1.urdf \
        --output public/robot/m1_edu
"""

import argparse
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path

import mujoco


def main():
    parser = argparse.ArgumentParser(description="准备 M1-EDU 浏览器仿真资产")
    parser.add_argument("--urdf", required=True, type=Path)
    parser.add_argument("--output", default=Path("public/robot/m1_edu"), type=Path)
    args = parser.parse_args()

    urdf = args.urdf.resolve()
    output = args.output.resolve()
    source_mesh_dir = urdf.parent.parent / "meshes"
    output.mkdir(parents=True, exist_ok=True)

    source = ET.parse(urdf).getroot()
    effort_by_joint = {
        joint.get("name"): float(joint.find("limit").get("effort", "2.3"))
        for joint in source.findall("joint")
        if joint.get("type") in {"revolute", "continuous"}
    }
    if not effort_by_joint:
        raise ValueError(f"URDF 中没有可驱动关节：{urdf}")

    spec = mujoco.MjSpec.from_file(str(urdf))
    root = ET.fromstring(spec.to_xml())
    compiler = root.find("compiler")
    if compiler is None:
        compiler = ET.Element("compiler")
        root.insert(0, compiler)
    compiler.set("angle", "radian")
    compiler.set("meshdir", ".")

    worldbody = root.find("worldbody")
    base = worldbody.find("body[@name='base_link']") if worldbody is not None else None
    if base is None:
        raise ValueError("转换后的模型缺少 base_link")
    base.insert(0, ET.Element("freejoint", {"name": "root"}))

    for mesh in root.findall("asset/mesh"):
        filename = Path(mesh.get("file", "")).name
        source_mesh = source_mesh_dir / filename
        if not source_mesh.is_file():
            raise FileNotFoundError(f"缺少网格文件：{source_mesh}")
        shutil.copy2(source_mesh, output / filename)
        mesh.set("file", filename)

    option = root.find("option")
    if option is None:
        option = ET.SubElement(root, "option")
    option.set("timestep", "0.002")
    option.set("gravity", "0 0 -9.81")

    actuator = root.find("actuator")
    if actuator is None:
        actuator = ET.SubElement(root, "actuator")
    for joint_name, effort in effort_by_joint.items():
        ET.SubElement(actuator, "motor", {
            "name": f"{joint_name}_motor",
            "joint": joint_name,
            "gear": "1",
            "ctrllimited": "true",
            "ctrlrange": f"{-effort:g} {effort:g}",
        })

    scene = output / "m1_edu.xml"
    ET.indent(root, space="  ")
    scene.write_text(ET.tostring(root, encoding="unicode", xml_declaration=True) + "\n")
    model = mujoco.MjModel.from_xml_path(str(scene))
    if model.nu != len(effort_by_joint) or model.nv != len(effort_by_joint) + 6:
        raise ValueError(f"模型自由度不匹配：nu={model.nu}, nv={model.nv}, joints={len(effort_by_joint)}")
    print(f"Prepared M1-EDU model: {scene} ({model.nu} actuators, {len(list(output.glob('*.STL')))} meshes)")


if __name__ == "__main__":
    main()
