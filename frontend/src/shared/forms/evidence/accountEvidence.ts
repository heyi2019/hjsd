import { readImageDataUrl } from "@/shared/lib/readImageDataUrl";

export const evidenceFileLimit = 3;
const videoLimitMB = 14;

export function evidenceHint(maxCount?: number) {
  const count = maxCount == null ? "" : `最多 ${maxCount} 个文件，`;
  return `${count}支持 MP4、MOV、WebM，单个视频不超过 ${videoLimitMB} MB`;
}

const videoTypes = new Map([["mp4", "video/mp4"], ["mov", "video/quicktime"], ["webm", "video/webm"]]);
export const evidenceAccept = "image/*,video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm";
export const isEvidenceVideo = (src: string) => /^data:video\/(mp4|quicktime|webm);base64,/i.test(src);

export async function readEvidence(file: File, signal?: AbortSignal): Promise<string> {
  if (file.type.startsWith("image/")) return readImageDataUrl(file, signal);
  const type = videoTypes.get(file.name.split(".").pop()?.toLowerCase() ?? "") ?? file.type;
  if (![...videoTypes.values()].includes(type) || (file.type && !file.type.startsWith("video/") && file.type !== "application/octet-stream")) {
    throw new RangeError("请选择图片或 MP4、MOV、WebM 视频");
  }
  if (!file.size || file.size > videoLimitMB * 1024 * 1024) throw new RangeError(`视频不能为空或超过 ${videoLimitMB} MB，请裁剪后重试`);
  return readImageDataUrl(file.type === type ? file : file.slice(0, file.size, type), signal);
}
