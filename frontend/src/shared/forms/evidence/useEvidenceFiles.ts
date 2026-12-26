import { mapEvidence } from "./evidenceBatch";
import type { UploadFile } from "antd/es/upload/interface";
import { useEffect, useRef, useState } from "react";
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
  const completed = useRef(new WeakMap<File, string>());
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
      // antd 对同一次多选逐项触发 onChange，只读取本轮最后一份完整列表。
      await Promise.resolve();
      if (signal.aborted) return;
      const sources = await mapEvidence(files, signal, async ({ url, originFileObj: file }) => {
        if (url || !file) return url;
        const cached = completed.current.get(file);
        if (cached) return cached;
        const result = await readEvidence(file, signal);
        if (!signal.aborted) completed.current.set(file, result);
        return result;
      });
      if (!sources || signal.aborted) return;
      const ready: UploadFile[] = [];
      const urls: string[] = [];
      sources.forEach((url, index) => {
        if (!url) return;
        const { uid, name, type } = files[index];
        urls.push(url);
        ready.push({ uid, name, type, status: "done", url });
      });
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
