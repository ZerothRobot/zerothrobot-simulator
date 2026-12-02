# Simulator 网格包与物理 MJCF 剥离

## 目标

在不降低画面质量的前提下减少机器人网格的传输体积，同时让 MuJoCo 不再为纯视觉网格读取原始 STL。

## 为什么二进制 STL 是浪费

二进制 STL 是"三角形汤"：每个三角形固定 50 字节（12 字节法线 + 36 字节三个顶点 + 2 字节属性），相邻三角形共用的顶点被反复记录。实测三款机器人：

| 机器人 | 三角形 | 去重后顶点 | 顶点复用率 |
|---|---:|---:|---:|
| Origo | 301,624 | 149,355 | 6.1× |
| Bridge / Mini3 | 535,850 | 199,795 | 8.0× |
| M1-EDU | 354,499 | 165,946 | 6.4× |

另外 STL 里的法线占 **24%** 的字节，而渲染端用 `flatShading` 就能从屏幕空间导数重算，不必传输。

## 方案

`scripts/pack-meshes.mjs` 把 MJCF 引用的全部 STL 打包成 `public/robot/<robot>/meshes.bin`（并生成 `.gz`）。v2 在 v1「顶点表 + 索引表 + 丢法线」的基础上，对顶点做 int16 量化并用 meshopt 编码：

```
magic "OMSH" | version u16 = 2 | meshCount u16
每个网格：
  nameLen u8 | name | vertexCount u32 | indexCount u32 | indexBytes u8
  quantMin 3×float32 | quantSpan 3×float32      ← 每轴量化区间，供浏览器反量化
  encVertexLen u32 | encIndexLen u32 | 补齐到 4 字节
  meshopt 编码的 int16 顶点（stride 8，第 4 分量补零）
  meshopt 编码的索引序列（uint16/uint32，逐位无损）
```

浏览器端 `src/simulator/mesh-pack.js` 用 `meshoptimizer/decoder` 解码后按 `((q+32768)/65535)×span+min` 反量化。解码器仅 **7.8 KB**（gzip），纯 JS、无需 WASM/COI，解码 3–6 ms。

三个有意的取舍：

| 决定 | 理由 |
|---|---|
| 顶点 int16 量化 + meshopt 顶点编码 | v1 曾结论「量化只省 6.4% 不值得」，但那是**裸 int16 + gzip**：量化破坏 gzip 压缩率，两效应抵消。meshopt 的专用顶点编码利用量化后的结构化字节流，实测再省 ~50%（见下表），最大误差仅 0.002–0.003 mm，远低于视觉阈值，且渲染与物理完全解耦（origo 碰撞 0 个 STL），量化零物理风险 |
| 索引经 meshopt 索引序列编码、逐位无损 | 索引不量化，解码后与原始完全一致；三角形数与拓扑不变 |
| 不做减面 | 编码压缩已省 ~50%，再减面视觉损失不可逆；留到确实需要时再做 |

## 物理 MJCF 剥离

页面用 Three.js 渲染，但同一份 MJCF 也交给 MuJoCo 编译。若不清除视觉 geom，MuJoCo 仍会读取原始 STL，压缩就白做了。

`src/simulator/physics-xml.js` 的 `stripVisualMeshes()` 负责生成"物理专用" MJCF：

- 判据：geom 的 `contype` 与 `conaffinity` 都为 0（自身属性或 `class` 默认值，支持嵌套 `<default>` 继承）
- 移除这类 geom 及其专属 `<mesh>` 资产
- 只保留仍被碰撞 geom 引用的网格文件

成立前提是每个 body 都有显式 `<inertial>`，视觉网格不参与质量与惯量计算。

## 验证

`tests/physics-model.test.mjs` 用 MuJoCo WASM 分别编译完整与剥离后的模型：

| 机器人 | ngeom | body / qpos / qvel / actuator | Δmass | Δinertia |
|---|---|---|---|---|
| Bridge | 51 → 27 | 全部一致 | 0 | 0 |
| Origo | 50 → 28 | 全部一致 | 0 | 0 |
| M1-EDU | 52 → 30 | 全部一致 | 0 | 0 |

`tests/mesh-pack.test.mjs` 校验网格包索引逐位无损、顶点 int16 量化误差在一个量化步长（span/65535）内、三角形数与 MJCF 声明一致。`tests/mesh-codec.test.mjs` 用合成网格驱动 pack/parse 纯函数往返，断言索引无损、量化精度界、编码后体积小于 float32 基线、错误标识/版本被拒绝。

## 结果

v2（meshopt int16）实测，`meshes.bin.gz` 相对 v1 再省约一半：

| 机器人 | 原 `STL.gz` | v1 `meshes.bin.gz` | v2 `meshes.bin.gz` | 物理仍需的 STL | v2 合计 | 相对原 STL |
|---|---:|---:|---:|---:|---:|---:|
| Bridge | 10.10 MB | 3.71 MB | 1.90 MB | 0.42 MB（左右踝碰撞网格） | 2.32 MB | −77% |
| Origo | 3.90 MB | 1.96 MB | 0.96 MB | 0 | 0.96 MB | −75% |
| M1-EDU | 7.42 MB | 3.00 MB | 1.33 MB | ~0（`imu_Link`） | 1.33 MB | −82% |

编码方案横向对比（gzip 后传输体积，三机型全量实测）：

| 方案 | origo | m1_edu | bridge | 最大误差 | 解码器(gz) | 解码耗时 |
|---|---:|---:|---:|---:|---:|---:|
| v1 float32 + gzip | 2.06 MB | 3.15 MB | 3.88 MB | 0（逐位无损） | 0 | ~0 |
| meshopt 无损 | 1.40 MB | 2.03 MB | 2.70 MB | 0（逐位无损） | 7.8 KB | 3.6–6.1 ms |
| **meshopt int16（采用）** | **1.01 MB** | **1.39 MB** | **1.99 MB** | **0.002–0.003 mm** | **7.8 KB** | **~4 ms** |
| Draco 14bit | 0.48 MB | 0.78 MB | 1.37 MB | 0.008–0.014 mm | 81.6 KB | 27–49 ms |

选 meshopt int16 而非 Draco：Draco 再省 ~20% 但解码器大 10 倍（81.6 KB vs 7.8 KB）、解码慢一个量级，且需第二套解码路径；meshopt int16 以单一小编解码器拿到 −50% 与 3 µm 误差，收益/复杂度比最高。Draco 留作移动端弱网可选档。不换 GLB：MuJoCo 只读 STL/OBJ/MSH，GLB 需内存重建 STL 喂物理，对 bridge 的网格碰撞体是额外复杂度。

Bridge 的左右踝是**网格碰撞体**（`class="collision"`，`contype=0 / conaffinity=1`，只与地形接触），必须保留原始 STL 供 MuJoCo 使用，因此多 0.42 MB。

**缓存版本**：网格包内容变更（v1→v2）必须 bump `src/shared/asset-cache.js` 的 `ASSET_CACHE_VERSION`（已 1→2），`purgeOldAssetCaches()` 会清掉回访用户 CacheStorage 里的旧 v1 包，避免版本 mismatch。

浏览器实测（headless Chrome，Mini3 静态参考）：

```
切换到 Mini3 → 观测 690 维 / 目标 520 维，页面零异常
运行 0.7 s 后进入稳态：z ≈ 0.456 m，膝 0.478 rad，hip_pitch −0.210 rad
此后 x/y 完全静止（1.4 s 起三位小数不变）
```

## 复现

```bash
npm run assets:compress          # 含 node scripts/pack-meshes.mjs
node --test tests/mesh-pack.test.mjs tests/mesh-codec.test.mjs tests/physics-model.test.mjs
npm run test:quantization        # int8 vs fp32 闭环等价性（较重，独立运行）
npm run build && npm run build:space
```

`meshes.bin` 与 `.gz` 由构建生成（`.gitignore` 已忽略）；`scripts/prune-build.mjs` 会从 `dist/` 删除未压缩的网格包，`scripts/finalize-space-build.mjs` 只把网格包与物理网格复制进 Space 产物。
