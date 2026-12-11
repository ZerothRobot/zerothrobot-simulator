// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    折痕法线 worker：网格包解码完就把每件网格的位置/索引发进来，在后台线程算完送回。
 *    主线程此时在下载碰撞网格、编译 MuJoCo，两者并行（最大那台机器人实测 1.7 s）。
 *
 * 协议：
 *    主线程 → worker：{ id, positions, indices }（两份数组都随消息 transfer）；建好后先发一条
 *                     { type: "lang", lang }（worker 的 location 看不到页面 URL 的 ?lang=）
 *    worker → 主线程：{ id, positions, normals, index, vertexCount }（同样 transfer），出错时 { id, error }
 */

import { creasedNormals } from "./mesh-normals-core.js";
import { setLang, tr } from "./i18n.js";

self.onmessage = (event) => {
  const data = event.data || {};
  if (data.type === "lang") {
    setLang(data.lang);
    return;
  }
  const { id, positions, indices, creaseAngle } = data;
  try {
    const baked = creasedNormals(positions, indices, creaseAngle);
    if (!baked) {
      self.postMessage({ id, error: tr("网格缺少索引或位置") });
      return;
    }
    self.postMessage(
      { id, positions: baked.positions, normals: baked.normals, index: baked.index, vertexCount: baked.vertexCount },
      [baked.positions.buffer, baked.normals.buffer, baked.index.buffer],
    );
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
};
