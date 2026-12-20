/** 按选择顺序等宽拼接。分两次逐张解码，避免同时保留全部原图位图。 */
export async function stitchScreenshots(files: File[], current: () => boolean) {
  async function bitmap(file: File) {
    try {
      return await createImageBitmap(file);
    } catch {
      throw new Error(`无法读取「${file.name}」，请换用 JPG、PNG 或 WebP 图片`);
    }
  }

  let widest = 0;
  let ratio = 0;
  const ratios: number[] = [];
  for (const file of files) {
    if (!current()) return;
    const image = await bitmap(file);
    widest = Math.max(widest, image.width);
    ratios.push(image.height / image.width);
    ratio += image.height / image.width;
    image.close();
  }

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
      const image = await bitmap(file);
      try {
        context.drawImage(image, 0, top, width, heights[index]);
      } finally {
        image.close();
      }
      top += heights[index];
    }
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(tooLarge)), "image/png"));
  } finally {
    canvas.width = canvas.height = 0;
  }
}
