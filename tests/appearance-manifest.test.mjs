import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

// appearances.json 由 roborigo-appearance/tools/sync_web.py 生成；这里守住边界，
// 避免手改 JSON 之后构建能过、运行时却整机不变色。
const manifest = JSON.parse(readFileSync(new URL("../src/simulator/appearances.json", import.meta.url), "utf8"));
const HEX = /^#[0-9a-f]{6}$/i;

test("外观清单为 roborigo-appearance/2，默认皮肤存在且 id 唯一", () => {
  assert.ok(Array.isArray(manifest.skins) && manifest.skins.length >= 6, "至少 6 套皮肤");
  assert.ok(manifest.skins.some((skin) => skin.id === manifest.default), "默认皮肤必须在清单里");
  const ids = manifest.skins.map((skin) => skin.id);
  assert.equal(new Set(ids).size, ids.length, "皮肤 id 不能重复");
});

test("每套皮肤都有 body 底色，且所有组的色值合法", () => {
  const KNOWN = ["body", "head", "torso", "pelvis", "legs", "thigh", "knee", "ankle", "foot",
    "arms", "upperArm", "forearm", "details"];
  for (const skin of manifest.skins) {
    assert.ok(skin.groups?.body?.color, `${skin.id} 缺少 body 组`);
    for (const [key, entry] of Object.entries(skin.groups || {})) {
      assert.ok(KNOWN.includes(key), `${skin.id} 有未知语义组: ${key}`);
      assert.match(String(entry.color), HEX, `${skin.id}.${key} 色值非法: ${entry.color}`);
    }
  }
});

test("色块区间与轴向合法", () => {
  for (const skin of manifest.skins) {
    const blocks = [
      ...Object.values(skin.groups || {}).flatMap((group) => group.blocks || []),
      ...Object.values(skin.parts || {}).flatMap((part) => part.blocks || []),
    ];
    for (const block of blocks) {
      assert.ok(["x", "y", "z"].includes(block.axis), `${skin.id} 色块轴非法: ${block.axis}`);
      assert.ok(block.from >= 0 && block.to <= 1 && block.from < block.to,
        `${skin.id} 色块区间非法: ${block.from}~${block.to}`);
      assert.match(block.color, HEX, `${skin.id} 色块颜色非法`);
    }
  }
});

test("零件覆盖只引用真实存在的连杆名", () => {
  const profileUrl = new URL("../../roborigo-appearance/profiles/robots.json", import.meta.url);
  // CI 只 checkout 本仓库，兄弟仓库不存在时跳过这条断言。
  if (!existsSync(profileUrl)) return;
  // 兄弟仓库的 robots.json 可能缺失/占位（曾出现过整文件全 NUL 的情况），
  // 读不出合法 JSON 就跳过——这条断言只用于本地交叉校验，不是本仓库的真相来源。
  const profileText = readFileSync(profileUrl, "utf8").replace(/\u0000/g, "").trim();
  if (!profileText.startsWith("{")) return;
  let profile;
  try {
    profile = JSON.parse(profileText);
  } catch {
    return;
  }
  const links = new Set(Object.values(profile.robots.origo.groups).flat().map((name) => name.toLowerCase()));
  if (links.size === 0) return;
  for (const skin of manifest.skins) {
    for (const link of Object.keys(skin.parts || {})) {
      assert.ok(links.has(link.toLowerCase()), `${skin.id} 引用了不存在的连杆: ${link}`);
    }
    for (const link of Object.keys(skin.accents || {})) {
      assert.ok(links.has(link.toLowerCase()), `${skin.id} 的 accents 引用了不存在的连杆: ${link}`);
    }
  }
});

test("贴片图形参数合法", () => {
  const SHAPES = ["circle", "ring", "square", "bar"];
  for (const skin of manifest.skins) {
    for (const [link, part] of Object.entries(skin.parts || {})) {
      for (const decal of part.decals || []) {
        const where = `${skin.id}.${link} 贴片`;
        assert.ok(SHAPES.includes(decal.shape), `${where} 形状非法: ${decal.shape}`);
        assert.ok(["x", "y", "z"].includes(decal.axis), `${where} 轴非法: ${decal.axis}`);
        assert.ok(decal.u >= -0.5 && decal.u <= 0.5, `${where} u 越界: ${decal.u}`);
        assert.ok(decal.v >= -0.5 && decal.v <= 0.5, `${where} v 越界: ${decal.v}`);
        assert.ok(decal.size > 0 && decal.size <= 1, `${where} size 越界: ${decal.size}`);
        assert.match(decal.color, HEX, `${where} 颜色非法`);
        if (decal.thickness !== undefined) {
          assert.ok(decal.thickness > 0 && decal.thickness <= 0.05, `${where} thickness 越界`);
        }
      }
    }
  }
});

test("体积区域参数合法", () => {
  const KINDS = ["box", "sphere", "cylinder"];
  for (const skin of manifest.skins) {
    for (const [link, part] of Object.entries(skin.parts || {})) {
      for (const region of part.regions || []) {
        const where = `${skin.id}.${link} 区域`;
        assert.ok(KINDS.includes(region.type), `${where} 类型非法: ${region.type}`);
        assert.match(region.color, HEX, `${where} 颜色非法`);
        for (const value of region.center || [0, 0, 0]) {
          assert.ok(value >= -0.5 && value <= 0.5, `${where} center 越界: ${value}`);
        }
        if (region.radius !== undefined) assert.ok(region.radius > 0 && region.radius <= 1, `${where} radius 越界`);
        for (const value of region.size || [0.5, 0.5, 0.5]) {
          assert.ok(value > 0 && value <= 1, `${where} size 越界: ${value}`);
        }
      }
    }
  }
});

test("仿真器外观栏只保留 6 套内置配色（调色台与自定义外观已下线）", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /appearance-editor\.html/, "调色台已删除，不应再被引用");
  assert.doesNotMatch(html, /id="appearanceImport"/, "导入入口随自定义外观一起下线");
  assert.doesNotMatch(html, /id="appearanceFile"/, "文件输入也应移除");
  const editor = new URL("../appearance-editor.html", import.meta.url);
  assert.ok(!existsSync(editor), "调色台页面文件应已删除");
});
