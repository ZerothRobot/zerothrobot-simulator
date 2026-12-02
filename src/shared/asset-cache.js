// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    CacheStorage 持久缓存包装。命中直用、未命中下载后写入；
 *    存储不可用（隐私模式、配额受限）时透明回退普通 fetch。
 *    资产文件名不含哈希，资产内容变更时必须 bump ASSET_CACHE_VERSION。
 */

export const ASSET_CACHE_VERSION = 2;
const CACHE_PREFIX = "origo-assets-";
const CACHE_NAME = `${CACHE_PREFIX}v${ASSET_CACHE_VERSION}`;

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
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map((key) => storage.delete(key)));
  } catch {
    // 清理失败不影响本次加载。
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
  let cache;
  try {
    cache = await storage.open(CACHE_NAME);
    const hit = await cache.match(request);
    if (hit) return hit;
  } catch {
    return resilientFetch(url, init);
  }
  const response = await resilientFetch(url, init);
  // 404（如 .gz 回退探测）与 HTML 错误页不入缓存。
  if (response.ok && !response.headers.get("content-type")?.includes("text/html")) {
    try {
      await cache.put(request, response.clone());
    } catch {
      // 配额不足时放弃写入，本次响应仍正常返回。
    }
  }
  return response;
}