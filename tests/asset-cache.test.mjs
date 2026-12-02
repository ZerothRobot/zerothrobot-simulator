// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    验证 CacheStorage 包装的命中/写入/回退与旧版本清理。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { ASSET_CACHE_VERSION, cachedFetch, purgeOldAssetCaches } from "../src/shared/asset-cache.js";

function stubCaches() {
  const stores = new Map();
  const openCalls = [];
  globalThis.caches = {
    open: async (name) => {
      openCalls.push(name);
      if (!stores.has(name)) {
        const entries = new Map();
        stores.set(name, {
          match: async (request) => entries.get(request.url)?.clone() ?? undefined,
          put: async (request, response) => { entries.set(request.url, response); },
        });
      }
      return stores.get(name);
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
  return { stores, openCalls };
}

function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    return handler(String(url), init);
  };
  return calls;
}

const okResponse = (body = "bytes", headers = {}) => new Response(body, { status: 200, headers });

test("未命中时下载并写入缓存，命中时不再下载", async () => {
  const { stores } = stubCaches();
  const calls = stubFetch(() => okResponse());
  const first = await cachedFetch("https://example.com/a.bin");
  assert.equal(await first.text(), "bytes");
  assert.equal(calls.length, 1);
  const second = await cachedFetch("https://example.com/a.bin");
  assert.equal(await second.text(), "bytes");
  assert.equal(calls.length, 1);
  assert.ok(stores.has(`origo-assets-v${ASSET_CACHE_VERSION}`));
});

test("404 与 HTML 错误页不入缓存", async () => {
  stubCaches();
  const calls = stubFetch((url) => (url.endsWith(".gz")
    ? new Response("missing", { status: 404 })
    : okResponse("<html>err</html>", { "content-type": "text/html" })));
  await cachedFetch("https://example.com/b.bin.gz");
  await cachedFetch("https://example.com/b.bin");
  await cachedFetch("https://example.com/b.bin.gz");
  await cachedFetch("https://example.com/b.bin");
  assert.equal(calls.length, 4);
});

test("CacheStorage 不可用时透明回退普通 fetch", async () => {
  globalThis.caches = undefined;
  const calls = stubFetch(() => okResponse());
  const response = await cachedFetch("https://example.com/c.bin");
  assert.equal(await response.text(), "bytes");
  assert.equal(calls.length, 1);
});

test("缓存打开失败时回退普通 fetch", async () => {
  globalThis.caches = { open: async () => { throw new Error("quota"); } };
  const calls = stubFetch(() => okResponse());
  const response = await cachedFetch("https://example.com/d.bin");
  assert.equal(await response.text(), "bytes");
  assert.equal(calls.length, 1);
});

test("purge 只清理旧版本缓存", async () => {
  const { stores } = stubCaches();
  stubFetch(() => okResponse());
  await cachedFetch("https://example.com/e.bin");
  stores.set("origo-assets-v0", {});
  stores.set("unrelated-cache", {});
  await purgeOldAssetCaches();
  assert.deepEqual([...stores.keys()].sort(), [`origo-assets-v${ASSET_CACHE_VERSION}`, "unrelated-cache"]);
});

test("同源网络失败重试后回退 hf-mirror，且按原始 URL 入缓存", async () => {
  const { stores } = stubCaches();
  const origin = "https://zerothrobot-zerothrobot-simulator.hf.space/policies/x.onnx.gz";
  const mirror = "https://hf-mirror.com/spaces/ZerothRobot/ZerothRobot-simulator/resolve/main/policies/x.onnx.gz";
  const calls = stubFetch((url) => {
    if (url === mirror) return okResponse("mirrored");
    throw new Error("network stall");
  });
  const response = await cachedFetch(origin);
  assert.equal(await response.text(), "mirrored");
  assert.deepEqual(calls, [origin, origin, mirror]);
  // 二次访问命中缓存（原始 URL key），不再走网络。
  const again = await cachedFetch(origin);
  assert.equal(await again.text(), "mirrored");
  assert.equal(calls.length, 3);
  assert.ok(stores.has(`origo-assets-v${ASSET_CACHE_VERSION}`));
});

test("404 立即返回不重试（.gz 探测回退依赖快速 404）", async () => {
  stubCaches();
  const calls = stubFetch(() => new Response("missing", { status: 404 }));
  const response = await cachedFetch("https://zerothrobot-zerothrobot-simulator.hf.space/a.bin.gz");
  assert.equal(response.status, 404);
  assert.equal(calls.length, 1);
});