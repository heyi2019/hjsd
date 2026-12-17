/** Blob → 触发浏览器下载。
 *
 *  objectURL 三连（createObjectURL → a.click → revokeObjectURL）此前在
 *  报表 / 附件 / 导入工作台各自复制了一份，收敛到此处统一使用。
 */
export function downloadBlob(blob: Blob, filename: string, releaseDelayMs = 0): void {
  const url = URL.createObjectURL(blob);
  let started = false;
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    started = true;
  } finally {
    // 大图下载保留浏览器接管时间，触发失败则立即回收。
    if (started && releaseDelayMs > 0) window.setTimeout(() => URL.revokeObjectURL(url), releaseDelayMs);
    else URL.revokeObjectURL(url);
  }
}
