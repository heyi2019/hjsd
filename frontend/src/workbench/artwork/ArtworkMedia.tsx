import { Image } from "antd";
import { useImagePreview } from "@/shared/hooks/useImagePreview";
import { useEffect, useRef, useState } from "react";
import { artworkImage, type Job } from "@/shared/api/artwork.api";

export function jobLabel(job: Job) {
  if (job.kind === "LEARN" && job.status === "SUCCEEDED") {
    return job.review === "withdrawn" ? "已撤回" : job.review === "pending" ? "未启用" : "已启用";
  }
  const labels: Record<string, string> = { WAITING_CONFIG: "待学习 · 等待配置", WAITING_DEVICE: "等待本地电脑",
    QUEUED: "排队中", RUNNING: job.step || "处理中", NEEDS_INPUT: "待补充", FAILED: "失败",
    SUCCEEDED: job.kind === "LEARN" ? "已学习" : "已完成" };
  return (job.kind === "DESCRIBE" ? "AI描述 · " : "") + (labels[job.status] ?? job.status);
}

// 仅缩略图排队，详情原图直接加载。队列只保留尚未开始的任务，卸载立即移除。
const waiting = new Set<() => void>();
let activePreviews = 0;

function schedulePreview(load: () => Promise<void>) {
  const start = () => {
    waiting.delete(start);
    activePreviews++;
    void load().finally(() => {
      activePreviews--;
      waiting.values().next().value?.();
    });
  };
  if (activePreviews < 4) start();
  else waiting.add(start);
  return () => waiting.delete(start);
}

export function AssetImage({ id, preview = false }: { id: number; preview?: boolean }) {
  return <ImageContent key={id + ":" + preview} id={id} preview={preview} />;
}

function ImageContent({ id, preview }: { id: number; preview: boolean }) {
  const imagePreview = useImagePreview();
  const placeholder = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState("");
  useEffect(() => {
    let objectUrl = "";
    const controller = new AbortController();
    const load = async () => {
      if (controller.signal.aborted) return;
      try {
        const blob = await artworkImage(id, preview, controller.signal);
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      } catch {
        if (!controller.signal.aborted) setUrl("error");
      }
    };
    let cancel: (() => void) | undefined;
    let observer: IntersectionObserver | undefined;
    if (preview && placeholder.current && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(entries => {
        if (cancel || controller.signal.aborted || !entries.some(entry => entry.isIntersecting)) return;
        observer?.disconnect();
        cancel = schedulePreview(load);
      }, { rootMargin: "240px 0px" });
      observer.observe(placeholder.current);
    } else if (preview) cancel = schedulePreview(load);
    else void load();
    return () => {
      observer?.disconnect();
      cancel?.();
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, preview]);
  if (url === "error") return <span>图片读取失败</span>;
  if (!url) return <span ref={placeholder} className={preview ? "art-preview-loading" : undefined}>加载图片…</span>;
  const alt = `图片 ${id}`;
  return preview ? <img alt={alt} src={url} /> : <Image src={url} alt={alt} preview={{ ...imagePreview, maxScale: 32 }} />;
}
