// Copyright (c) 2026-2027 zh
/**
 * 内容：
 *    封装 localStorage 访问，在隐私模式或存储配额受限时回退到默认值。
 */

export function readPreference(key, fallback = "") {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writePreference(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 存储不可用时只跳过持久化，页面行为保持不变。
  }
}
