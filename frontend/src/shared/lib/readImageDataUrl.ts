/** 读取本地图片；读取失败或中断时让调用方处理错误。 */
export function readImageDataUrl(file: Blob, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return Promise.reject(new Error("图片读取中断"));
  const reader = new FileReader();
  const cancel = () => reader.abort();
  return new Promise<string>((resolve, reject) => {
    signal?.addEventListener("abort", cancel, { once: true });
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("图片读取失败"));
    reader.onabort = () => reject(new Error("图片读取中断"));
    reader.readAsDataURL(file);
  }).finally(() => signal?.removeEventListener("abort", cancel));
}
