import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import * as THREE from "three";

import { PartPaint, shaderUniforms } from "../src/simulator/appearance-paint.js";
import { ruleMaterial } from "../src/simulator/appearance-rules.js";

// 颜色不再烘进顶点：规则打包成 uniform，由注入的着色器逐片元求值。
// 这里的断言在 roborigo-appearance/tests 里都有对应的镜像（同一份规则 + 对拍夹具），
// 导出端则用同一条边界去切几何。

const UNIT = { low: [0, 0, 0], high: [1, 1, 1] };

function paintOf(part, box = UNIT) {
  return new PartPaint(part, box.low, box.high);
}

test("没有规则时整件只有底色", () => {
  const paint = paintOf({ color: "#112233" });
  assert.equal(paint.hasRules, false);
  assert.equal(paint.colorAt(0.1, 0.2, 0.3), "#112233");
});

test("色带区间端点算在区间内", () => {
  const paint = paintOf({ color: "#112233", blocks: [{ axis: "z", from: 0.5, to: 1, color: "#FF0000" }] });
  assert.equal(paint.colorAt(0, 0, 0.2), "#112233");
  assert.equal(paint.colorAt(0, 0, 0.5), "#ff0000");
  assert.equal(paint.colorAt(0, 0, 1), "#ff0000");
});

test("优先级：图案 > 区域 > 色带 > 底色", () => {
  const paint = paintOf({
    color: "#112233",
    blocks: [{ axis: "z", from: 0, to: 1, color: "#ff0000" }],
    regions: [{ type: "box", center: [0, 0, 0], size: [1, 1, 1], color: "#00ff00" }],
    decals: [{ shape: "circle", axis: "z", u: 0, v: 0, size: 0.5, color: "#0000ff" }],
  });
  assert.equal(paint.colorAt(0.5, 0.5, 0.99), "#0000ff", "正对 +z 面命中图案");
  assert.equal(paint.colorAt(0.5, 0.5, 0.49), "#00ff00", "离开贴面后半空间退回区域");
});

test("环形图案把中心让给区域", () => {
  const paint = paintOf({
    color: "#112233",
    regions: [{ type: "box", center: [0, 0, 0], size: [1, 1, 1], color: "#00ff00" }],
    decals: [{ shape: "ring", axis: "z", u: 0, v: 0, size: 0.8, inner: 0.5, color: "#0000ff" }],
  });
  assert.equal(paint.colorAt(0.8, 0.5, 0.99), "#0000ff");
  assert.equal(paint.colorAt(0.5, 0.5, 0.99), "#00ff00");
});

test("贴片只管该轴前半空间（与导出端一致）", () => {
  const paint = paintOf({
    color: "#112233",
    decals: [{ shape: "circle", axis: "x", u: 0, v: 0, size: 0.6, color: "#0000ff" }],
  });
  const decal = paint.decals[0];
  assert.equal(decal.depth, 0.5, "深度窗口 = 半个 span，图案沿曲面包到轮廓");
  assert.equal(paint.colorAt(0.99, 0.5, 0.5), "#0000ff");
  assert.equal(paint.colorAt(0.2, 0.5, 0.5), "#112233");
});

test("shaderUniforms 把规则压成定长数组", () => {
  const paint = paintOf({
    color: "#112233",
    blocks: [{ axis: "z", from: 0.4, to: 0.6, color: "#ff0000" }],
    regions: [{ type: "sphere", center: [0, 0, 0], radius: 0.3, color: "#00ff00" }],
    decals: [{ shape: "ring", axis: "x", u: 0.1, v: -0.2, size: 0.4, inner: 0.5, color: "#0000ff" }],
  });
  const uniforms = shaderUniforms(paint);
  assert.deepEqual(uniforms.low, [0, 0, 0]);
  assert.deepEqual(uniforms.span, [1, 1, 1]);
  assert.deepEqual(uniforms.base.map((value) => Math.round(value * 255)), [0x11, 0x22, 0x33]);
  assert.equal(uniforms.blocks.length, 1);
  assert.equal(uniforms.blocks[0].axis, 2, "z 轴");
  assert.deepEqual(uniforms.blocks[0].from ? [uniforms.blocks[0].from, uniforms.blocks[0].to] : [], [0.4, 0.6]);
  assert.equal(uniforms.regions[0].kind, 1, "球体 = 1");
  assert.equal(uniforms.decals[0].shape, 1, "环 = 1");
  assert.deepEqual(uniforms.decals[0].center, [0.1, -0.2]);
  assert.equal(uniforms.decals[0].depth, 0.5);
  assert.equal(uniforms.decals[0].inner, 0.5);
});

test("竖向圆角图案保留平直边并收圆四角", () => {
  const paint = paintOf({
    color: "#111111",
    decals: [{ shape: "rounded", axis: "x", size: .4, aspect: .5, color: "#ffffff" }],
  });
  assert.equal(paint.colorAt(1, .5, .86), "#ffffff", "竖边中段应在图案内");
  assert.equal(paint.colorAt(1, .69, .86), "#111111", "外侧直角应被圆角裁掉");
});

test("表面图片使用胸甲局部坐标投影，不增加几何", () => {
  const paint = paintOf({
    color: "#111111",
    textures: [{ axis: "x", center: [0, .2], size: [.1, .2], src: "/brand/mark.png" }],
  });
  const uniforms = shaderUniforms(paint);
  assert.equal(uniforms.textures.length, 1);
  assert.equal(uniforms.textures[0].face, 1);
  assert.equal(uniforms.textures[0].depth, .5);
  assert.deepEqual(uniforms.textures[0].center, [0, .2]);
  assert.deepEqual(uniforms.textures[0].size, [.1, .2]);
});

test("规则材质把 uniform 与 varying 注入标准材质", () => {
  const paint = paintOf({
    color: "#112233",
    decals: [{ shape: "circle", axis: "x", u: 0, v: 0, size: 0.5, color: "#ff0000" }],
  });
  const material = ruleMaterial(shaderUniforms(paint));
  assert.ok(material instanceof THREE.MeshStandardMaterial);
  assert.equal(material.userData.uniforms.uDecalCount.value, 1);
  assert.equal(material.customProgramCacheKey(), "appearance-rules-v2:2:2:2:2");

  const shader = {
    uniforms: {},
    vertexShader: "#include <common>\nvoid main() {\n#include <begin_vertex>\n}",
    fragmentShader: "#include <common>\nvoid main() {\n#include <color_fragment>\n}",
  };
  material.onBeforeCompile(shader);
  assert.match(shader.vertexShader, /varying vec3 vRuleLocal;/, "顶点着色器要有局部坐标 varying");
  assert.match(shader.vertexShader, /vRuleLocal = position;/, "要把局部坐标写进 varying");
  assert.match(shader.fragmentShader, /uniform vec3 uRuleLow;/, "片元着色器要有规则 uniform");
  assert.match(shader.fragmentShader, /diffuseColor\.rgb = ruleColor;/, "最终要覆盖漫反射色");
  assert.ok(shader.uniforms.uDecalCount, "uniform 要挂到 shader 上");
  assert.equal(shader.uniforms.uDecalCount.value, 1);
});

test("局部涂装可单独覆盖粗糙度与金属度", () => {
  const paint = paintOf({
    color: "#dfe2e4",
    regions: [{ type: "box", center: [0, 0, 0], size: [.5, .5, .5], color: "#0b1015" }],
    finish: { roughness: .16, metalness: .32 },
  });
  const material = ruleMaterial(shaderUniforms(paint));
  assert.deepEqual(material.userData.uniforms.uRuleFinish.value.toArray(), [.16, .32, 1]);
  const shader = {
    uniforms: {},
    vertexShader: "#include <common>\nvoid main() {\n#include <begin_vertex>\n}",
    fragmentShader: "#include <common>\nvoid main() {\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>\n}",
  };
  material.onBeforeCompile(shader);
  assert.match(shader.fragmentShader, /ruleHit\) roughnessFactor = uRuleFinish\.x/);
  assert.match(shader.fragmentShader, /ruleHit\) metalnessFactor = uRuleFinish\.y/);
});

test("同样容量复用材质，不同容量换容量档位", () => {
  const one = paintOf({ color: "#112233", decals: [{ shape: "circle", axis: "x", size: 0.5, color: "#ff0000" }] });
  const first = ruleMaterial(shaderUniforms(one));
  const same = ruleMaterial(shaderUniforms(one), first);
  assert.equal(same, first, "容量不变要复用，避免重编译");

  const three = paintOf({
    color: "#112233",
    decals: [1, 2, 3].map((index) => ({ shape: "circle", axis: "x", u: index / 10, size: 0.2, color: "#00ff00" })),
  });
  const bigger = ruleMaterial(shaderUniforms(three), first);
  assert.notEqual(bigger, first, "容量变大必须换材质");
  assert.equal(bigger.customProgramCacheKey(), "appearance-rules-v2:2:2:4:2");
});

// ---------- 与导出端对拍 ----------
const fixtureUrl = new URL("../../roborigo-appearance/tests/fixtures/paint-parity.json", import.meta.url);
const fixture = existsSync(fixtureUrl) ? JSON.parse(readFileSync(fixtureUrl, "utf8")) : null;

test("探针点上的颜色必须与导出端一致", { skip: fixture ? false : "兄弟仓库 roborigo-appearance 不在" }, () => {
  const paint = new PartPaint(fixture.part, fixture.box.low, fixture.box.high);
  assert.deepEqual(
    fixture.probes.map((probe) => paint.colorAt(probe[0], probe[1], probe[2])),
    fixture.probe_colors,
    "同一点在渲染端与导出端必须得到同一个颜色",
  );
});
