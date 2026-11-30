/** 读取本地图片；读取失败或中断时让调用方处理错误。 */
export function readImageDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("图片读取失败"));
    reader.onabort = () => reject(new Error("图片读取中断"));
    reader.readAsDataURL(file);
  });
}
