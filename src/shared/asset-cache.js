// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    CacheStorage 持久缓存包装。命中直用、未命中下载后写入；
 *    存储不可用（隐私模式、配额受限）时透明回退普通 fetch。
 *    资产文件名不含哈希，资产内容变更时必须 bump ASSET_CACHE_VERSION。
 */

export const ASSET_CACHE_VERSION = 3;
const CACHE_PREFIX = "origo-assets-";
// 启动预取（index.html 的内联脚本）与主程序必须写/读同一个缓存名：
// 这个名字由 Vite 插件在构建/开发时注入 HTML（见 scripts/lib/vite-asset-cache-name.mjs），
// 不再在 HTML 里手写版本号，避免 bump 版本后两边对不上。
export const ASSET_CACHE_NAME = `${CACHE_PREFIX}v${ASSET_CACHE_VERSION}`;

// HF 大文件走 LFS/CDN，部分网络（如大陆）会连接建立但 body 停摆。
// 单请求超时 + 同源重试 + hf-mirror 回退，避免启动进度无限卡 0%。
const FETCH_TIMEOUT_MS = 12000;
const HF_MIRROR_SPACE = "ZerothRobot/ZerothRobot-simulator";

function mirrorUrl(url) {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.endsWith(".hf.space")) return null;
    return `https://hf-mirror.com/spaces/${HF_MIRROR_SPACE}/resolve/main/${parsed.pathname.replace(/^\//, "")}`;
  } catch {
    return null;
  }
}

async function fetchWithTimeout(url, init, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function resilientFetch(url, init) {
  const candidates = [url, url];
  const mirror = mirrorUrl(url);
  if (mirror) candidates.push(mirror);
  let lastError;
  for (const candidate of candidates) {
    try {
      // 404 等 HTTP 状态会正常 resolve，不触发重试（.gz 探测依赖快速 404 回退）。
      return await fetchWithTimeout(candidate, init, FETCH_TIMEOUT_MS);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function cacheStorage() {
  try {
    return typeof caches === "undefined" ? null : caches;
  } catch {
    return null;
  }
}

export async function purgeOldAssetCaches() {
  const storage = cacheStorage();
  if (!storage) return;
  try {
    const keys = await storage.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== ASSET_CACHE_NAME)
      .map((key) => storage.delete(key)));
  } catch {
    // 清理失败不影响本次加载。
  }
}

// 立即发出请求并把响应体交给消费方，同时在后台写进资产缓存；登记给 cachedFetch，
// 正式请求看到同一个 in-flight 就直接接管这具响应体，不重复下载、也不用等写盘。
// fetch 在调用时同步发出，所以主线程被长任务（模型构建）占住时它照样在路上——
// 这正是把策略侧 4.7 MB 挪进构建窗口所需要的。
export function prefetchAsset(url) {
  const registry = (globalThis.__assetPrefetch ||= {});
  if (registry[url]) return registry[url];
  let task;
  try {
    task = (async () => {
      const storage = cacheStorage();
      let cache = null;
      if (storage) {
        try {
          cache = await storage.open(ASSET_CACHE_NAME);
          const hit = await cache.match(url);
          if (hit) return hit;
        } catch {
          cache = null;
        }
      }
      const response = await fetchWithTimeout(url, undefined, FETCH_TIMEOUT_MS);
      if (!response.ok || response.headers.get("content-type")?.includes("text/html")) return undefined;
      // 写盘放后台：响应体先给消费方（进度条从第一个字节起就走），磁盘不再卡在关键路径上。
      if (cache) cache.put(url, response.clone()).catch(() => {});
      return response;
    })().catch(() => undefined);
  } catch {
    return null;
  }
  registry[url] = task;
  return task;
}

// 构建期注入的小文件字节（≤ 4 KB 的碰撞网格等）。LFS 资产要先 302 跳到跨源 CDN 再等源站首字节，
// 线上实测一个 180 B 的 STL 也要 0.6–2.8 s；这点字节直接给，值一条请求。
function inlineResponse(url) {
  const payload = globalThis.__assetInline?.[url];
  if (!payload) return null;
  try {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Response(bytes, {
      status: 200,
      headers: { "content-type": "application/octet-stream", "content-length": String(bytes.length) },
    });
  } catch {
    return null;
  }
}

export async function cachedFetch(url, init) {
  const storage = cacheStorage();
  if (!storage) return resilientFetch(url, init);
  let request;
  try {
    request = new Request(url, init);
  } catch {
    return resilientFetch(url, init);
  }
  if (request.method !== "GET" || !/^https?:/.test(request.url)) return resilientFetch(url, init);
  const inlined = inlineResponse(request.url);
  if (inlined) return inlined;
  // index.html 的启动预取与主 bundle 并行在跑：同一个 URL 直接接管预取的响应体，
  // 不重复下载，也不用等它落盘（写盘在后台跑）。
  const pending = globalThis.__assetPrefetch?.[request.url];
  if (pending) {
    delete globalThis.__assetPrefetch[request.url];
    try {
      const prefetched = await pending;
      if (prefetched) return prefetched;
    } catch {
      // 预取失败按未命中处理，下面照常走缓存 / 网络。
    }
  }
  let cache;
  try {
    cache = await storage.open(ASSET_CACHE_NAME);
    const hit = await cache.match(request);
    if (hit) return hit;
  } catch {
    return resilientFetch(url, init);
  }
  const response = await resilientFetch(url, init);
  // 404（如 .gz 回退探测）与 HTML 错误页不入缓存。
  if (response.ok && !response.headers.get("content-type")?.includes("text/html")) {
    // 同样放后台写：消费方马上开始读流，不被磁盘反压。
    try {
      cache.put(request, response.clone()).catch(() => {});
    } catch {
      // 配额不足时放弃写入，本次响应仍正常返回。
    }
  }
  return response;
}