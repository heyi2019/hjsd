/** 部分浏览器能显示图片，却没有可用的 createImageBitmap。 */
async function readScreenshot(file: File) {
  if (typeof createImageBitmap === "function") {
    try {
      const image = await createImageBitmap(file);
      return { image, width: image.width, height: image.height, close: () => image.close?.() };
    } catch {
      // 使用原生图片元素再尝试一次。
    }
  }
  const image = new Image();
  const url = URL.createObjectURL(file);
  const close = () => {
    image.removeAttribute("src");
    URL.revokeObjectURL(url);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = reject;
      image.src = url;
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error();
    return { image, width: image.naturalWidth, height: image.naturalHeight, close };
  } catch {
    close();
    throw new Error(`无法读取「${file.name}」，请换用 JPG、PNG 或 WebP 图片`);
  }
}

/** 按选择顺序等宽拼接。分两次逐张解码，避免同时保留全部原图位图。 */
export async function stitchScreenshots(files: File[], current: () => boolean) {
  let widest = 0;
  let ratio = 0;
  const ratios: number[] = [];
  for (const file of files) {
    if (!current()) return;
    const decoded = await readScreenshot(file);
    widest = Math.max(widest, decoded.width);
    ratios.push(decoded.height / decoded.width);
    ratio += decoded.height / decoded.width;
    decoded.close();
  }

  if (!current()) return;
  // 为手机浏览器限制画布总像素与单边长度，超长图片整体等比缩小。
  const width = Math.floor(Math.min(widest, 16384, 16384 / ratio, Math.sqrt(16_000_000 / ratio)));
  let offset = 0;
  const heights = ratios.map(value => {
    const start = Math.round(offset);
    offset += value * width;
    return Math.round(offset) - start;
  });
  const height = heights.reduce((sum, h) => sum + h, 0);
  const tooLarge = "长图过大，请减少图片数量后重试";
  if (!width || heights.includes(0) || height > 16384) throw new Error(tooLarge);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error(tooLarge);
    let top = 0;
    for (const [index, file] of files.entries()) {
      if (!current()) return;
      const decoded = await readScreenshot(file);
      try {
        if (!current()) return;
        context.drawImage(decoded.image, 0, top, width, heights[index]);
      } finally {
        decoded.close();
      }
      top += heights[index];
    }
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(tooLarge)), "image/png"));
  } finally {
    canvas.width = canvas.height = 0;
  }
}
