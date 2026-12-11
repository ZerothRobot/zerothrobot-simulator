// 资源体积清单（public/asset-sizes.json，由 scripts/write-asset-sizes.mjs 生成）。
// 只用来在下载开始前就知道整包的真实传输量；单个文件仍以响应头为准，清单过期也不会算错。
let table = null;
let pending = null;

export function loadAssetSizes(base = import.meta.env.BASE_URL) {
  if (table) return Promise.resolve(table);
  pending ??= fetch(`${base}asset-sizes.json`, { cache: "no-cache" })
    .then((response) => (response.ok ? response.json() : {}))
    .then((json) => { table = json && typeof json === "object" ? json : {}; return table; })
    .catch(() => { table = {}; return table; });
  return pending;
}

// 实际会下载的字节数：有 .gz 就是 .gz 的大小，否则是原文件大小；清单里没有就返回 null。
export function transferSize(path) {
  const key = String(path ?? "").replace(/^\/+/, "").replace(/\.gz$/, "");
  const row = table?.[key];
  if (!row) return null;
  return row[0] > 0 ? row[0] : row[1];
}

// 预登记一个下载：total = 实际传输字节（.gz 优先），raw = 解压后字节。
// 响应被浏览器透明解压（Content-Encoding: gzip）时，进度要按 raw 这个口径比，
// 否则 loaded（解压后）会和 content-length（压缩后）打架，显示出自相矛盾的 "X / Y"。
export function declareAsset(path) {
  const key = String(path ?? "").replace(/^\/+/, "").replace(/\.gz$/, "");
  const row = table?.[key];
  if (!row) return { loaded: 0, total: null, raw: 0 };
  return { loaded: 0, total: row[0] > 0 ? row[0] : row[1], raw: row[1] };
}

// 某个场景 XML 启动时要下的文件清单：[进度读数的键, 实际传输字节, 解压后字节]。
// 构建期按场景 XML 算好（scripts/write-asset-sizes.mjs），运行时据此在下载开始前就把整包
// 登记进读数——否则总量会先只有引擎那一份，等场景 XML 到了才补齐。
export function packageFiles(scenePath) {
  const key = String(scenePath ?? "").replace(/^\/+/, "");
  const rows = table?.["@packages"]?.[key];
  return Array.isArray(rows) ? rows : [];
}
