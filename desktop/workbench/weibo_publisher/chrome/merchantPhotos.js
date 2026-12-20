import { isGameScreen } from "./gameScreen.js";

const imageOrigins = new Set(["https://file.kejinlianmeng.com", "https://file.hswlkj.com", "https://img.lygzh.com"]);

async function download(src) {
  const url = new URL(src);
  if (url.protocol !== "https:" || !imageOrigins.has(url.origin) ||
      url.username || url.password) throw new Error("source");
  const response = await fetch(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(12000) });
  const limit = 12 * 1024 * 1024;
  if (!response.ok || Number(response.headers.get("content-length")) > limit) throw new Error("http");
  const blob = await response.blob();
  if (!["image/png", "image/jpeg", "image/avif"].includes(blob.type) || blob.size > limit) throw new Error("format");
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width * bitmap.height > 32000000) throw new Error("size");
    if (!isGameScreen(bitmap)) return null;
    const scale = Math.min(1, 1920 / bitmap.width);
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.89 });
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return "data:image/jpeg;base64," + btoa(binary);
  } finally { bitmap.close(); }
}

export async function photos(urls) {
  const images = [];
  let size = 0;
  // 每次只处理一件，下载并发最多两张，整件完成后才交给 ERP。
  for (let i = 0; i < urls.length; i += 2) {
    const pair = await Promise.all(urls.slice(i, i + 2).map(download));
    for (const image of pair) {
      if (!image) continue;
      size += image.length;
      if (size > 16 * 1024 * 1024) throw new Error("large");
      images.push(image);
    }
  }
  return { images, filtered: urls.length - images.length };
}
