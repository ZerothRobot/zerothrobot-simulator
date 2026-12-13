import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { parseBrowserArgs } from "../scripts/verify-browser.mjs";

const emptyEnv = {};

test("浏览器回归统一使用显式URL、CDP和输出参数", () => {
  const options = parseBrowserArgs([
    "--url", "https://example.com/",
    "--cdp", "http://127.0.0.1:9222",
    "--out", ".screenshots/example",
    "--profiles", "desktop,phone",
  ], emptyEnv);
  assert.equal(options.url, "https://example.com/");
  assert.equal(options.out, ".screenshots/example");
  assert.deepEqual(options.profiles, ["desktop", "phone"]);
  assert.throws(() => parseBrowserArgs(["--profiles", "other"], emptyEnv), /profiles/);
  assert.throws(() => parseBrowserArgs(["--unknown"], emptyEnv), /Unknown/);
  assert.throws(() => parseBrowserArgs(["--url", "https://user:password@example.com/"], emptyEnv), /credentials/);
});

test("旧截图入口沿用原环境变量但共用新实现", () => {
  const options = parseBrowserArgs([], {
    CAPTURE_URL: "https://example.com/",
    CAPTURE_CDP: "http://127.0.0.1:9222",
    CAPTURE_OUT: ".screenshots/legacy",
  });
  assert.equal(options.url, "https://example.com/");
  assert.equal(options.out, ".screenshots/legacy");
});

test("浏览器工具不再各自实现WebSocket连接", async () => {
  const scripts = [
    "verify-browser.mjs",
    "capture-product-appearance.mjs",
    "capture-m1-refinements.mjs",
    "capture-m3-refinements.mjs",
    "capture-minimal.mjs",
    "audit-ui.mjs",
    "preview-shots.mjs",
  ];
  for (const script of scripts) {
    const source = await readFile(new URL(`../scripts/${script}`, import.meta.url), "utf8");
    assert.ok(!source.includes("new WebSocket("), script);
    assert.ok(!source.includes("/json/new?about:blank"), script);
  }
  const legacy = await readFile(new URL("../scripts/capture-product-appearance.mjs", import.meta.url), "utf8");
  assert.ok(legacy.includes('from "./verify-browser.mjs"'));
});
