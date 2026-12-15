// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    下载预压缩的二进制资源并在浏览器内解压。
 *    优先读取同路径的 .gz 文件，服务端未提供压缩文件时回退到原始文件。
 *    下载经 CacheStorage 持久缓存，二次访问免网络。
 */

import { cachedFetch } from "./asset-cache.js";

export const supportsGzipDecompression = () => typeof DecompressionStream === "function";

// 会话内记住没有 .gz 的资源，避免每次加载都重复探测 404。
const missingGzip = new Set();

async function readTrackedResponse(response, onProgress) {
  if (!response.ok) throw new Error(`资源加载失败 (${response.status})`);
  if (!response.body) return response.arrayBuffer();
  const header = Number(response.headers.get("content-length"));
  // 服务端带 Content-Encoding 时浏览器已透明解压：流里的字节是解压后的大小，
  // 和 content-length（压缩后）不是一个单位，不能拿来算百分比或显示"X / Y"。
  const decoded = Boolean(response.headers.get("content-encoding"));
  const total = !decoded && Number.isFinite(header) && header > 0 ? header : null;
  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress?.({ loaded, total: total === null ? null : Math.max(total, loaded), decoded });
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes.buffer;
}

async function decompressGzip(response, onProgress) {
  // 静态服务器可能对 .gz 文件设置 Content-Encoding: gzip，此时浏览器已解压。
  const bytes = await readTrackedResponse(response, onProgress);
  if (response.headers.get("content-encoding") === "gzip") return bytes;
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 2) {
    throw new Error("压缩资源读取为空或格式不完整");
  }
  // 直接写入 DecompressionStream，避免依赖 Blob.stream().pipeThrough()。
  // 读写必须并行：等待 readable 消费的同时写入 compressed bytes，避免背压互等。
  const decompressor = new DecompressionStream("gzip");
  const outputTask = new Response(decompressor.readable).arrayBuffer();
  const inputTask = (async () => {
    const writer = decompressor.writable.getWriter();
    await writer.write(new Uint8Array(bytes));
    await writer.close();
  })();
  const [output] = await Promise.all([outputTask, inputTask]);
  return output;
}

async function readArrayBuffer(response, path, onProgress) {
  if (!response.ok) throw new Error(`资源加载失败 (${response.status}): ${path}`);
  if (response.headers.get("content-type")?.includes("text/html")) {
    throw new Error(`资源 ${path} 返回了网页而非文件，请刷新页面或重启仿真服务`);
  }
  return readTrackedResponse(response, onProgress);
}

export async function fetchBinary(path, onProgress) {
  if (path.endsWith(".gz")) return decompressGzip(await cachedFetch(path), onProgress);
  if (supportsGzipDecompression() && !missingGzip.has(path)) {
    const compressed = await cachedFetch(`${path}.gz`);
    if (compressed.ok && !compressed.headers.get("content-type")?.includes("text/html")) {
      // 只有确认不存在压缩文件时才回退。下载或解压异常若回退到原始文件，
      // 在只发布 .gz 的 Space 上会制造第二个误导性的 404。
      return await decompressGzip(compressed, onProgress);
    }
    missingGzip.add(path);
  }
  return readArrayBuffer(await cachedFetch(path), path, onProgress);
}

export async function createWasmUrl(path, onProgress) {
  if (!supportsGzipDecompression()) {
    throw new Error("当前浏览器不支持 DecompressionStream，无法加载压缩后的 WASM 文件。");
  }
  const compressed = await cachedFetch(`${path}.gz`);
  if (!compressed.ok) throw new Error(`WASM 资源加载失败 (${compressed.status}): ${path}.gz`);
  const bytes = await decompressGzip(compressed, onProgress);
  return URL.createObjectURL(new Blob([bytes], { type: "application/wasm" }));
}

// 有些静态托管（例如 Hugging Face Space 的 *.static.hf.space）会把 .mjs 以 text/plain
// 返回，浏览器随即拒绝把它当作模块加载，报错形如
// "Failed to fetch dynamically imported module"。这里先取回源码文本，再用 Blob
// 重新声明 MIME 生成模块 URL，从而不受托管方 MIME 配置影响。
export async function createModuleUrl(path) {
  const response = await cachedFetch(path);
  if (!response.ok) throw new Error(`推理运行时加载失败 (${response.status}): ${path}`);
  const source = await response.text();
  return URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
}