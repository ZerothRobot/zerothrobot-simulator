# Simulator 功能补齐与设备分级设计（2026-11-18）

状态：已获用户批准（范围 A+B+C+D；SuperMimic 只改文档；档位入口=顶栏徽章+下拉；触屏导航=长按地面）。
依据：dev/research/2026-11-community-and-online-demo-research.md 实测数据；microduck-simulator 与 BE UNLIMITED（web_re/21_beunlimited）竞品分析；LeggedStudio web/sim2sim UI 组织借鉴（仅思路，不复制 AGPL 代码）。

## 目标与约束

- 功能完整但不臃肿：零新依赖；批 D 不加新功能区，只重组披露层级；删除面板拖拽逻辑。
- 保护核心差异化：渲染/物理解耦（软件 GL 8.4fps 下仿真仍 1.000×），任何改动不得把物理/推理挪进渲染帧。
- 移动端（≤890px）现有互斥面板/抽屉行为保持不变。
- 明确不做：Worker 推理、WebGPU、多人房间、UGC、手柄震动、低模网格第二套构建产物、首页设计语言全面统一。

## 批 A · 修复与止损

1. `src/simulator/terrain-editor.js` 补 `import { elementBoxes, newTerrainElement } from "./terrain-model.js"`（现调用未导入，触发即 ReferenceError）；补回归测试。
2. 页面隐藏时渲染 rAF 一并停止（现仅停物理，main.js 渲染循环无条件续帧）；恢复时重启。
3. scene.js resize 时同步 `setPixelRatio(min(devicePixelRatio, 档位上限))`（现仅创建时设一次）。
4. README：67/70 行 `docs/` 死链改 `dev/design/`；SuperMimic 描述改为"单视图+参考虚影"（referencePanel 保持 display:none，不恢复双视图）。

## 批 B · 设备分级与性能

### quality.js（新，纯函数，Node 可测）

- `detectCapabilities(env)`：三路媒体查询 (pointer:coarse)/(pointer:fine)/(hover:hover) + maxTouchPoints + 短边尺寸 + deviceMemory + WebGL 渲染器字符串（WEBGL_debug_renderer_info，含 SwiftShader/llvmpipe/Software 判软件 GL）。lastInput 追踪（pointerType/keydown）动态更新触屏判定；借鉴 BE UNLIMITED。
- `resolveTier(caps, preference)`：preference ∈ auto/full/balanced/light，存 localStorage（复用 shared/storage.js），手动优先。自动规则：软件 GL→light；触屏且短边≤1024 或 deviceMemory≤4→balanced；其余→full。
- `QUALITY_PROFILES`：full {dpr:2, shadows:true, aa:true} / balanced {dpr:1.5, shadows:true, aa:true} / light {dpr:1, shadows:false, aa:false}。
- `createFpsGovernor()`：渲染帧间隔 EMA；持续 <24fps 达 5s 降一档；只降不升（会话内）；自动降档不写偏好；回调通知 UI。
- AA 约束：WebGL 上下文创建属性，按启动档位定死；运行时切档只动 DPR 与阴影，不重建渲染器。

### asset-cache.js（新）

- CacheStorage `origo-sim-${CACHE_VERSION}`；`cachedFetch(url)` 命中直用、未命中 fetch 后 put；CacheStorage 不可用（隐私模式等）透明回退普通 fetch。
- 接入 shared/binary.js fetchBinary 之前；gz 回退逻辑不动。覆盖 WASM/网格包/碰撞 STL/ONNX/动作样例。
- `CACHE_VERSION` 放 config.js，资产变更手动 bump；启动时清理旧版本缓存。

### scene.js 与接线

- `createScene(mount, profile)` 按档案建渲染器；暴露 `applyQuality(profile)`（setPixelRatio、shadowMap.enabled、key.castShadow、材质 needsUpdate）。
- main.js：顶栏档位徽章+下拉（自动/完整/均衡/轻量）；自动降档 toast 说明原因；fps 调节器挂渲染 rAF。
- 加载进度在字节聚合之上加阶段文案（物理引擎/机器人模型/策略）。
- 启动拆包（克制版）：terrain-editor、supermimic 模块动态 import 首次使用加载；terrainXml 生成从 main.js 移入 physics-xml.js；不整体重构 main.js。

## 批 C · 交互补齐

1. 触屏导航：长按地面 ~500ms 设目标，按压缩放圈反馈，位移超阈值取消；桌面 dblclick 保留。
2. 错误分类：WASM OOM（RangeError/内存消息）、策略加载失败、WebGL 丢失分别给可操作下一步文案（双语）。
3. 策略失败降级有出路：回退 holdProfile 占位姿态 + toast 提示重试，不卡死（借鉴 BE UNLIMITED baseline 回退）。
4. dock tab 键盘导航（方向键切换、焦点可见）；固定位面板后拖拽移除，键盘可达性由原生 tab 序保证。

## 批 D · 桌面 UI 重构（按屏幕分级披露）

| 屏幕 | 布局 |
|---|---|
| ≥1100px | 全屏画布 + 固定位 HUD：顶栏 + 右侧固定 dock + 左下角卡 |
| 890–1100px | dock 收图标条，点击展开覆盖层 |
| ≤890px | 现状不变 |

- 顶栏：选择器 + 开始/暂停 + 重置常驻 + 档位徽章 + 时钟/fps；工具菜单只留录制/导出/引导/全屏。
- 右侧固定 dock ~340px 可滚动：tab 监测/地形/指令，tab 条常驻，监测默认打开；复用现有三个 panel 内容 DOM。
- 左下角卡：键帽格 WASD/QE 实时高亮 + 相机取景/跟随按钮（新增小功能，轻量档/触屏关闭键帽）。
- C 键/按钮隐藏全部 HUD，状态写 URL `?hud=0`。
- 删除面板拖拽；CSS token 化单主题（保留浅色纸感）；不复制 AGPL 代码。

## 测试与验收

- 新增 Node 单测：quality 检测/档位/fps 调节器、asset-cache 命中/回退、terrain-editor 回归、长按导航状态机（纯逻辑部分）。
- `npm run check`（双构建 + 全测试）必须通过。
- 浏览器实测（dev server + CDP）：桌面完整档、移动断点、软件 GL 降档、长按导航、HUD 隐藏、键盘 tab 导航。
- 完成后多视角评审：移动端触屏 / 低配软件 GL / 桌面 power user / 新手+a11y 四个视角走查并落实优化。