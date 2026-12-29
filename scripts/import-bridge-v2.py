"""Import extracted mini3_develop_v2.0 and get_up_contract folders (NumPy)."""
import hashlib
import json
from pathlib import Path
import shutil
import struct
import sys
import xml.etree.ElementTree as ET

import numpy as np

model, package = map(Path, sys.argv[1:])
robot = Path("public/robot/bridge")
out = Path("public/policies/bridge/getup")
out.mkdir(exist_ok=True)


def convert_obj(src, dest):
    vertices, faces = [], []
    for line in src.read_text().splitlines():
        if line.startswith("v "):
            vertices.append(list(map(float, line.split()[1:4])))
        if line.startswith("f "):
            ids = [int(x.split("/")[0])-1 for x in line.split()[1:]]
            for j in range(1, len(ids)-1):
                faces.append([ids[0], ids[j], ids[j+1]])
    triangles = np.array(vertices)[faces]
    normals = np.cross(triangles[:,1]-triangles[:,0], triangles[:,2]-triangles[:,0])
    normals /= np.maximum(1e-30, np.linalg.norm(normals, axis=1, keepdims=True))
    records = np.zeros(len(faces), dtype=[("normal","<3f"),("points","<9f"),("attr","<u2")])
    records["normal"], records["points"] = normals, triangles.reshape(-1,9)
    dest.write_bytes(bytes(80)+struct.pack("<I",len(records))+records.tobytes())


tree = ET.parse(model/"mjcf/mini3.xml")
root = tree.getroot()
root.find("compiler").set("meshdir", ".")
ET.SubElement(root, "option", timestep="0.002", iterations="50", ls_iterations="50")
for mesh in root.findall("asset/mesh"):
    src = model/"meshes"/mesh.get("file")
    dest = robot/src.with_suffix(".STL").name.replace("head_Link", "head_link")
    if src.suffix == ".obj":
        convert_obj(src, dest)
    else:
        shutil.copyfile(src, dest)
    mesh.set("file", dest.name)
ET.indent(tree)
tree.write(robot/"bridge.xml", encoding="utf-8")
cfg = json.loads((package/"any_pose/config.json").read_text())
with np.load(package/"any_pose/transition.npz") as z:
    cfg.update(W=z["W"].tolist(), base=z["base"].tolist())
for actor in cfg["actors"]:
    folder = package/actor
    spec = json.loads((folder/"contract.json").read_text())
    for file, key in [("onnx","onnx_sha256"),("reference","goal_sha256")]:
        assert hashlib.sha256((folder/spec[file]).read_bytes()).hexdigest() == spec[key]
    shutil.copyfile(folder/spec["onnx"], out/(actor+".onnx"))
    goal = np.load(folder/spec["reference"])
    assert goal.shape == (spec["steps"],520)
    goal.astype("<f4").tofile(out/(actor+".bin"))
    limits = json.loads((folder/"limits_deploy.json").read_text())
    with np.load(folder/"joint_config.npz") as z:
        assert z["names"].tolist() == [j.get("name") for j in root.findall(".//worldbody//joint")]
        shared = dict(lo=limits["effective_lower"], hi=limits["effective_upper"],
                      rpm=spec["no_load_rpm"], cap=limits["max_torque"],
                      **{k:z[k].tolist() for k in ("kp","kd","q0","rad","names")})
        for k,v in shared.items():
            assert cfg.setdefault(k,v) == v
Path("src/simulator/bridge-getup-config.json").write_text(json.dumps(cfg, separators=(",",":")))
with np.load(package/"validation/demo_starts.npz") as z:
    starts = [dict(qpos=s[1:29].tolist(), qvel=s[29:56].tolist(), expert=str(e))
              for s,e in zip(z["state"],z["expert"])]
    Path("tests/bridge-starts.json").write_text(json.dumps(starts,indent=2))
