import { EyeOutlined, PlayCircleOutlined } from "@ant-design/icons";
import { Spin } from "antd";
import { useEffect, useRef, useState } from "react";
import { attachmentsApi } from "@/shared/api/attachments.api";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import "./SavedProofThumbnail.css";

export function SavedProofThumbnail({ file, label, pending, onOpen }: {
  file: { id: number; file_name: string }; label: string; pending: boolean; onOpen: () => void;
}) {
  const video = /\.(mp4|mov|webm)$/i.test(file.file_name);
  const tile = useRef<HTMLSpanElement>(null);
  const session = useRequestSession(file.id);
  const [thumb, setThumb] = useState<string>();
  useEffect(() => {
    if (video || !tile.current) return;
    const { token, signal } = session.startRead();
    let url: string | undefined;
    const load = () => {
      void attachmentsApi.thumbnail(file.id, signal).then(blob => {
        if (!session.isCurrent(token)) return;
        url = URL.createObjectURL(blob);
        setThumb(url);
      }).catch(() => { if (session.isCurrent(token)) setThumb(""); });
    };
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer?.disconnect();
        load();
      }
    }, { rootMargin: "120px" });
    if (observer) observer.observe(tile.current);
    else load();
    return () => { observer?.disconnect(); if (url) URL.revokeObjectURL(url); };
  }, [file.id, session, video]);
  return <span ref={tile} className="proof-gallery__tile">
    <button type="button" className="proof-gallery__open"
      aria-label={label} title={file.file_name}
      disabled={pending} onClick={onOpen}>
      {thumb && <img className="proof-gallery__thumb" src={thumb} alt="" />}
      <span className="proof-gallery__zoom">{pending ? <Spin size="small" /> : video
        ? <PlayCircleOutlined /> : <EyeOutlined />}</span>
    </button>
  </span>;
}
