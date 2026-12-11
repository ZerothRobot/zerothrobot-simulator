// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    把仿真加载/运行错误归类，并给出可操作的双语下一步提示。
 *    纯函数，按错误类型与消息特征匹配；未知错误兜底。
 */


import { tr } from "./i18n.js";

export function classifySimulatorError(error) {
  const message = String(error?.message || error || "");
  if (error instanceof RangeError || /memory|out of bounds|\boom\b/i.test(message)) {
    return {
      kind: "memory",
      hint: tr("浏览器内存不足，无法完成加载。请关闭其他标签页后刷新，或把画质设为「轻量」。 (Out of memory. Close other tabs and reload, or set quality to Light.)"),
    };
  }
  if (/webgl|context lost|上下文/i.test(message)) {
    return {
      kind: "webgl",
      hint: tr("WebGL 不可用或渲染上下文丢失。请确认浏览器已启用硬件加速后刷新；若反复出现，把画质设为「轻量」。 (WebGL unavailable or context lost. Enable hardware acceleration and reload; set quality to Light if it recurs.)"),
    };
  }
  if (/策略|policy|onnx|inference|session|维度/i.test(message)) {
    return {
      kind: "policy",
      hint: tr("策略模型加载或校验失败。请重新选择该策略重试；若仍失败，换一个策略或刷新页面。 (Policy failed to load or validate. Re-select it to retry, or try another policy.)"),
    };
  }
  if (/failed to fetch|network|加载失败|资源|fetch/i.test(message)) {
    return {
      kind: "network",
      hint: tr("资源下载失败，可能是网络中断。请检查网络后重试；已下载的资源有本地缓存，重试会更快。 (Asset download failed. Check your connection and retry; downloaded assets are cached locally.)"),
    };
  }
  return {
    kind: "unknown",
    hint: tr("发生未知错误。请刷新页面重试；若反复出现，请记录错误信息并反馈。 (Unexpected error. Reload to retry; report the message below if it persists.)"),
  };
}