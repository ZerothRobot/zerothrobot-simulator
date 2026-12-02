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

`scripts/pack-meshes.mjs` 把 MJCF 引用的全部 STL 打包成 `public/robot/<robot>/meshes.bin`（并生成 `.gz`）：

```
magic "OMSH" | version u16 | meshCount u16
每个网格：
  nameLen u8 | name | vertexCount u32 | indexCount u32 | indexBytes u8 | 补齐到 4 字节
  顶点坐标 vertexCount × 3 × float32   ← 原始 float32，逐位无损
  索引     indexCount × uint32
```

三个有意的取舍：

| 决定 | 理由 |
|---|---|
| 顶点保持 float32，不做量化 | 实测量化只能再省 **6.4%**（3.37 → 3.16 MB），因为量化把 gzip 压缩率从 40% 拉到 75%，两种效应互相抵消；不值得引入精度损失和额外代码 |
| 索引固定 uint32 | uint16 虽然原始体积减半，但 gzip 后 **更大**（4.00 MB vs 3.71 MB）——递增的 32 位序列更利于压缩，而传输用的是 gz |
| 不做减面 | 编码压缩已经省 60%，再减面最多再省 40%，但视觉损失不可逆；减面方案留到确实需要时再做 |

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

`tests/mesh-pack.test.mjs` 逐三角形比对网格包与原始 STL 的每一个 float32 坐标，证明打包无损。

## 结果

| 机器人 | 原 `STL.gz` | 现在 `meshes.bin.gz` | 物理仍需的 STL | 合计 | 变化 |
|---|---:|---:|---:|---:|---:|
| Bridge | 10.10 MB | 3.71 MB | 0.42 MB（左右踝碰撞网格） | 4.13 MB | −59% |
| Origo | 3.90 MB | 1.96 MB | 0 | 1.96 MB | −50% |
| M1-EDU | 7.42 MB | 3.00 MB | ~0（`imu_Link`） | 3.00 MB | −60% |

Bridge 的左右踝是**网格碰撞体**（`class="collision"`，`contype=0 / conaffinity=1`，只与地形接触），必须保留原始 STL 供 MuJoCo 使用，因此多 0.42 MB。

浏览器实测（headless Chrome，Mini3 静态参考）：

```
切换到 Mini3 → 观测 690 维 / 目标 520 维，页面零异常
运行 0.7 s 后进入稳态：z ≈ 0.456 m，膝 0.478 rad，hip_pitch −0.210 rad
此后 x/y 完全静止（1.4 s 起三位小数不变）
```

## 复现

```bash
npm run assets:compress          # 含 node scripts/pack-meshes.mjs
node --test tests/mesh-pack.test.mjs tests/physics-model.test.mjs
npm run build && npm run build:space
```

`meshes.bin` 与 `.gz` 由构建生成（`.gitignore` 已忽略）；`scripts/prune-build.mjs` 会从 `dist/` 删除未压缩的网格包，`scripts/finalize-space-build.mjs` 只把网格包与物理网格复制进 Space 产物。
