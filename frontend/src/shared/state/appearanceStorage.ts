// 隐私模式和存储配额限制不影响当前窗口的外观。
export function readAppearance(key: string) {
  try { return window.localStorage.getItem(key); }
  catch { return null; }
}

export function saveAppearance(key: string, value: string) {
  try { window.localStorage.setItem(key, value); }
  catch { /* 保留 Provider 的内存状态。 */ }
}
