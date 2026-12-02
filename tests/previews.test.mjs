import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";

// public/previews/*.png 由 scripts/preview-shots.mjs 生成（固定机位、2:1、无 UI）。
// 这里守住三件事：每套皮肤都有图、图是能用的 2:1 PNG、没有多出来的孤儿图。
const manifest = JSON.parse(readFileSync(new URL("../src/simulator/appearances.json", import.meta.url), "utf8"));
const DIR = new URL("../public/previews/", import.meta.url);

function pngSize(buffer) {
  const signature = "89504e470d0a1a0a";
  if (buffer.subarray(0, 8).toString("hex") !== signature) return null;
  if (buffer.subarray(12, 16).toString("ascii") !== "IHDR") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

const ROBOT_KEYS = ["origo", "bridge", "m1Edu"];

test("每台机器人 × 每套皮肤都有一张竖版缩略图", () => {
  assert.ok(existsSync(DIR), "缺少 public/previews/，先跑 node scripts/preview-shots.mjs --robot <key>");
  for (const robot of ROBOT_KEYS) {
    for (const skin of manifest.skins) {
      const path = new URL(`${robot}/${skin.id}.png`, DIR);
      assert.ok(existsSync(path), `${robot} 缺少缩略图 public/previews/${robot}/${skin.id}.png`);
    }
  }
});

test("缩略图是竖版 PNG，体积可控", () => {
  for (const robot of ROBOT_KEYS) {
    for (const skin of manifest.skins) {
      const path = new URL(`${robot}/${skin.id}.png`, DIR);
      if (!existsSync(path)) continue;
      const buffer = readFileSync(path);
      const size = pngSize(buffer);
      assert.ok(size, `${robot}/${skin.id}.png 不是有效 PNG`);
      // 卡片是竖条，出图固定竖版；尺寸变化说明生成脚本或裁剪被改坏了。
      assert.ok(size.height > size.width, `${robot}/${skin.id}.png 不是竖版：${size.width}x${size.height}`);
      assert.ok(size.height >= 480, `${robot}/${skin.id}.png 高度过小：${size.height}`);
      assert.ok(size.width >= 200, `${robot}/${skin.id}.png 宽度过小：${size.width}`);
      assert.ok(buffer.length < 300 * 1024, `${robot}/${skin.id}.png 体积过大：${(buffer.length / 1024).toFixed(0)}KB`);
    }
  }
});

test("没有多余的孤儿缩略图", () => {
  if (!existsSync(DIR)) return;
  const knownSkins = new Set(manifest.skins.map((skin) => `${skin.id}.png`));
  const top = readdirSync(DIR);
  // 顶层只允许三台机器人的目录，不允许散落的 png（旧版扁平结构）
  assert.deepEqual(top.filter((name) => name.endsWith(".png")), [], "public/previews 顶层不应再有扁平缩略图");
  for (const robot of ROBOT_KEYS) {
    const extras = readdirSync(new URL(`${robot}/`, DIR)).filter((name) => name.endsWith(".png") && !knownSkins.has(name));
    assert.deepEqual(extras, [], `${robot}/ 里有清单之外的图：${extras.join(", ")}`);
  }
});

test("缩略图不是空文件", () => {
  for (const robot of ROBOT_KEYS) {
    for (const skin of manifest.skins) {
      const path = new URL(`${robot}/${skin.id}.png`, DIR);
      if (!existsSync(path)) continue;
      assert.ok(statSync(path).size > 4 * 1024, `${robot}/${skin.id}.png 太小，可能是空图`);
    }
  }
});
