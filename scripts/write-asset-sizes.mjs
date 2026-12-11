// 生成 public/asset-sizes.json：每个资源"实际会下载的字节数"。
// 有 .gz 兄弟的就是 .gz 的大小（fetchBinary 优先取它），否则是原文件大小。
//
// 为什么需要：以前进度是逐文件回调的，启动路径只拿当前文件的 loaded/total，
// 于是条先按 meshes.bin 的 4.8 MiB 冲到 100%，物理网格开始后总量又变成 7.4 MiB，
// 显示的"X / Y"和真实传输量对不上。有了这份清单，整包总量从第一秒就是真实值。
import { readdirSync, statSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join, relative } from "node:path";
import { stripVisualMeshes } from "../src/simulator/physics-xml.js";

const root = process.cwd();
const publicDir = join(root, "public");
const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
};

const sizes = {};
let entries = 0;
for (const file of walk(publicDir)) {
  const rel = relative(publicDir, file).replace(/\\/g, "/");
  if (rel === "asset-sizes.json") continue;
  const isGzip = rel.endsWith(".gz");
  // 只剩 .gz 的资源（wasm 就属于这种）：键去掉 .gz 后缀，运行时按无后缀路径查。
  const key = isGzip ? rel.slice(0, -3) : rel;
  if (sizes[key]) continue;
  const rawPath = isGzip ? file.slice(0, -3) : file;
  const gzPath = isGzip ? file : `${file}.gz`;
  const raw = !isGzip && existsSync(rawPath) ? statSync(rawPath).size : 0;
  const gz = existsSync(gzPath) ? statSync(gzPath).size : 0;
  if (!gz && raw < 1024) continue; // 小文件不占额度，manifest 只留真正会下载的
  // raw 是"解压后"的字节数：静态服务器给 .gz 带上 Content-Encoding: gzip 时浏览器已透明解压，
  // 流里走的就是这个口径。所以有 .gz 就直接量 .gz 解压后的长度（可能与磁盘上的原文件不同版本），
  // 没有 .gz 才是原文件大小。个别 .gz 不是合法 gzip（浏览器会回退到原文件），按原文件大小记。
  let decompressed = raw;
  if (gz) {
    try { decompressed = gunzipSync(readFileSync(gzPath)).length; }
    catch { console.warn(`[asset-sizes] ${rel} 不是合法 gzip，按原文件大小记`); decompressed = raw || gz; }
  }
  sizes[key] = gz ? [gz, decompressed] : [0, raw];
  entries += 1;
}

// 机器人包：每个场景 XML 启动时要下哪些文件（渲染网格包 + 碰撞网格），按运行时同一套
// stripVisualMeshes 算出来，保证与实际请求一字不差。运行时拿到清单就能在下载开始前把整包
// 登记进进度读数——否则线上会先只显示引擎那 2.5 MiB，等场景 XML 到了才补成 9.9 MiB。
const packages = {};
const robotRoot = join(publicDir, "robot");
if (existsSync(robotRoot)) {
  for (const dir of readdirSync(robotRoot)) {
    const dirPath = join(robotRoot, dir);
    if (!statSync(dirPath).isDirectory()) continue;
    for (const name of readdirSync(dirPath)) {
      if (!name.endsWith(".xml")) continue;
      const xml = readFileSync(join(dirPath, name), "utf8");
      if (!/<mujoco\b/.test(xml)) continue;
      const meshDir = /<compiler\b[^>]*?\bmeshdir="([^"]+)"/.exec(xml)?.[1] || "";
      const meshPrefix = meshDir === "." || !meshDir ? "" : `${meshDir}/`;
      const rel = `robot/${dir}/`;
      const rows = [["meshes.bin", `${rel}meshes.bin`]];
      for (const file of stripVisualMeshes(xml).physicsMeshFiles) {
        const simplified = `${rel}physics/${file}`;
        const hasSimplified = existsSync(join(publicDir, simplified)) || existsSync(join(publicDir, `${simplified}.gz`));
        rows.push([file, hasSimplified ? simplified : `${rel}${meshPrefix}${file}`]);
      }
      // [进度读数的键, 实际传输字节, 解压后字节]
      packages[`${rel}${name}`] = rows.map(([key, path]) => [key, sizes[path]?.[0] || sizes[path]?.[1] || 0, sizes[path]?.[1] || 0]);
    }
  }
}

writeFileSync(join(publicDir, "asset-sizes.json"), JSON.stringify({ ...sizes, "@packages": packages }));
console.log(`[asset-sizes] ${entries} 个资源、${Object.keys(packages).length} 个机器人包 → public/asset-sizes.json`);
