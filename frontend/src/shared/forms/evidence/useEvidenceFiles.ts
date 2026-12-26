import type { UploadFile } from "antd/es/upload/interface";
import { useEffect, useState } from "react";
import { useFileReadSignal } from "@/shared/hooks/useFileReadSignal";
import { isEvidenceVideo, readEvidence } from "./accountEvidence";

export interface EvidenceFilesOptions {
  namePrefix: string;
  value?: string[];
  onChange?: (next: string[]) => void;
  onReadStatus: (message: string) => void;
  maxCount?: number;
}

/** 表单只接收完整读取的文件。重新选取、移除或卸载时取消旧批次。 */
export function useEvidenceFiles({ namePrefix, value, onChange, onReadStatus, maxCount }: EvidenceFilesOptions) {
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [readError, setReadError] = useState<{ message: string; retryable: boolean } | null>(null);
  const beginRead = useFileReadSignal(null);

  useEffect(() => {
    setFileList((current) => {
      const currentUrls = current.map((file) => file.url).filter((url): url is string => Boolean(url));
      const nextUrls = value ?? [];
      if (currentUrls.length === nextUrls.length && currentUrls.every((url, index) => url === nextUrls[index])) {
        return current;
      }
      return nextUrls.map((url, index) => ({ uid: `${namePrefix}-${index}`, name: `${namePrefix}${index + 1}`, status: "done" as const, url }));
    });
  }, [namePrefix, value]);
  const handleChange = (next: { fileList: UploadFile[] }) => {
    const signal = beginRead();
    const files = next.fileList.slice(0, maxCount);
    setFileList(files);
    setReadError(null);
    const readingLabel = files.some(file => file.type?.startsWith("video/") || (file.url && isEvidenceVideo(file.url))) ? "凭证" : "图片";
    onReadStatus(files.length ? `${readingLabel}正在读取，请稍后提交` : "");
    const prepare = async () => {
      const ready: UploadFile[] = [];
      const urls: string[] = [];
      for (const file of files) {
        if (signal.aborted) return;
        const url = file.url ?? (file.originFileObj ? await readEvidence(file.originFileObj, signal) : undefined);
        if (!url) continue;
        urls.push(url);
        // 编码完成后仅保留表单使用的数据，释放原始文件和旧预览引用。
        ready.push({ uid: file.uid, name: file.name, type: file.type, status: "done", url });
      }
      if (signal.aborted) return;
      onReadStatus("");
      setFileList(ready);
      onChange?.(urls);
    };
    void prepare().catch((error) => {
      if (signal.aborted) return;
      const message = error instanceof RangeError ? error.message
        : files.some(file => file.type?.startsWith("video/")) ? "视频读取失败，请移除或重新选择" : "图片读取失败，请移除或重新选择";
      onReadStatus(message);
      setReadError({ message, retryable: !(error instanceof RangeError) });
    });
  };
  return {
    fileList, readError, handleChange,
    reading: fileList.some(file => !file.url),
    canAdd: maxCount == null || fileList.length < maxCount,
    retry: () => handleChange({ fileList }),
    beforeUpload(file: File) {
      onReadStatus(file.type.startsWith("video/") ? "凭证正在读取，请稍后提交" : "图片正在读取，请稍后提交");
      return false as const;
    },
  };
}
