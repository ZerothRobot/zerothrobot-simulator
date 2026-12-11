// 体积清单里的机器人包文件清单：必须与场景 XML 解析出的碰撞网格一一对应，
// 否则启动进度读数会在下载开始前就登记错的总量（真实传输量对不上）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripVisualMeshes } from "../src/simulator/physics-xml.js";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const manifest = JSON.parse(readFileSync(new URL("../public/asset-sizes.json", import.meta.url), "utf8"));

test("清单带机器人包文件清单：每个场景 XML 的渲染网格包与碰撞网格都在", () => {
  const packages = manifest["@packages"];
  assert.ok(packages && typeof packages === "object", "清单缺 @packages");
  const scenes = Object.keys(packages);
  assert.ok(scenes.includes("robot/origo_rl_jax_v22/scene.xml"), `场景清单缺默认场景：${scenes.join(", ")}`);

  for (const [scene, rows] of Object.entries(packages)) {
    assert.ok(Array.isArray(rows) && rows.length >= 1, `${scene} 没有行`);
    assert.equal(rows[0][0], "meshes.bin", `${scene} 第一行不是 meshes.bin`);
    for (const [key, transfer, raw] of rows) {
      assert.ok(typeof key === "string" && key.length > 0, `${scene} 行的键为空`);
      assert.ok(Number.isFinite(transfer) && transfer > 0, `${scene} 的 ${key} 传输字节为 ${transfer}`);
      assert.ok(Number.isFinite(raw) && raw > 0, `${scene} 的 ${key} 解压字节为 ${raw}`);
    }
  }
});

test("包文件清单与运行时解析出的碰撞网格一致", () => {
  const packages = manifest["@packages"];
  for (const [scene, rows] of Object.entries(packages)) {
    const xml = readFileSync(`${publicDir}${scene}`, "utf8");
    const expected = stripVisualMeshes(xml).physicsMeshFiles;
    const keys = rows.slice(1).map((row) => row[0]);
    assert.deepEqual(keys, expected, `${scene} 的碰撞网格清单与 stripVisualMeshes 不一致`);
    // 每个清单路径在磁盘上都得有对应资源（.gz 或原文件），否则会 404 并把进度总量算错。
    const directory = scene.slice(0, scene.lastIndexOf("/") + 1);
    const meshDir = /<compiler\b[^>]*?\bmeshdir="([^"]+)"/.exec(xml)?.[1] || "";
    const meshPrefix = meshDir === "." || !meshDir ? "" : `${meshDir}/`;
    for (const file of expected) {
      const simplified = `${publicDir}${directory}physics/${file}`;
      const raw = `${publicDir}${directory}${meshPrefix}${file}`;
      assert.ok(
        existsSync(simplified) || existsSync(`${simplified}.gz`) || existsSync(raw) || existsSync(`${raw}.gz`),
        `${scene} 的 ${file} 在磁盘上找不到`,
      );
    }
  }
});
