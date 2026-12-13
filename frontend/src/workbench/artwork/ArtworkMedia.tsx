import { useEffect, useState } from "react";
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

export function AssetImage({ id, preview = false }: { id: number; preview?: boolean }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let objectUrl = "";
    const controller = new AbortController();
    setUrl("");
    void artworkImage(id, preview, controller.signal).then(blob => {
      if (!controller.signal.aborted) {
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      }
    }).catch(() => { if (!controller.signal.aborted) setUrl("error"); });
    return () => { controller.abort(); URL.revokeObjectURL(objectUrl); };
  }, [id, preview]);
  if (url === "error") return <span>图片读取失败</span>;
  if (!url) return <span>加载图片…</span>;
  const image = <img alt={`图片 ${id}`} src={url} />;
  return preview ? image : <a href={url} target="_blank" rel="noreferrer">{image}</a>;
}
