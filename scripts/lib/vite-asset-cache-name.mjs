// 把 CacheStorage 的缓存名注入 index.html。
//
// 启动预取脚本（index.html 的内联 <script>）在主 bundle 之前运行，会先 caches.open(...)
// 查一圈缓存。这个缓存名必须和 src/shared/asset-cache.js 的 ASSET_CACHE_NAME 完全一致，
// 否则预取永远 miss，还会让 cachedFetch 接管预取的网络响应、绕过主程序已经写好的缓存。
// 历史上这里手写成 "origo-assets-v2"，版本升到 v3 后每次访问都重复下载 2.66 MB 的
// mujoco wasm。现在 HTML 里只留占位符，名字从源码导出，dev / build / space 三套配置共用。

import { ASSET_CACHE_NAME } from "../../src/shared/asset-cache.js";

export const ASSET_CACHE_PLACEHOLDER = "__ASSET_CACHE_NAME__";

export function assetCacheNamePlugin() {
  return {
    name: "inject-asset-cache-name",
    transformIndexHtml(html) {
      if (!html.includes(ASSET_CACHE_PLACEHOLDER)) return html;
      return html.replaceAll(ASSET_CACHE_PLACEHOLDER, ASSET_CACHE_NAME);
    },
  };
}
