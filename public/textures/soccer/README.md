# 足球场素材

| 文件 | 来源 | 处理 |
|---|---|---|
| `pitch.png` | `dm_control/locomotion/soccer/assets/pitch/pitch_nologo_m.png` | 缩放到 1024×768（4:3，与 dm_control 的 12×9 场地比例一致），31 KB |
| `ball.png` | `dm_control/locomotion/soccer/assets/soccer_ball/*.png`（6 面） | 按 cube 贴图方向烘成 512×256 经纬图（球面 UV 直接铺一次），26 KB |

`dm_control` 由 DeepMind 以 Apache License 2.0 发布；这里用的是 `nologo` 变体，不含赛事标识。

- 场地沿用 dm_control 的 `_DEFAULT_PITCH_SIZE = (12, 9)` 的 4:3 比例，本项目取 **5×3.75 m**（贴图 1:1 贴合，标线不被拉伸）。
- 球贴图不能只拿 `front` 平铺：那是 cube 的一个面，平铺会有拉伸与接缝。这里把六面按 cube 方向采样、
  烘成等距圆柱投影，正好对上 three.js 球面的 UV。
- 两张图合计约 57 KB，比程序化生成（约 1.3 MB canvas 纹理）更省。
- 足球按迷你球规格：半径 0.06 m、质量 0.16 kg（5 m 场地配套）；贴图与 dm_control 的 size 5 球共用。
