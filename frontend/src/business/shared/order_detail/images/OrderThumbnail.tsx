import { Image } from "antd";
import { useEffect, useRef, useState } from "react";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useImageOriginalLoader, type AccountImageField } from "./imageOriginalContext";

// 新版按可视范围读取缩略图，旧响应和编辑中的本地图片只延迟解码。
export function OrderThumbnail({ src, field, index, alt, onClick }: {
  src: string; field?: AccountImageField; index: number; alt: string; onClick: () => void;
}) {
  const placeholder = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const loader = useImageOriginalLoader();
  const session = useRequestSession(loader);
  const [thumbnail, setThumbnail] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const deferred = src.startsWith("deferred-image:");
  useEffect(() => {
    const node = placeholder.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    }, { rootMargin: "160px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !deferred || !loader || !field) return;
    const token = session.start();
    setThumbnail(undefined);
    void loader(field, index, true).then(value => {
      if (session.isCurrent(token)) setThumbnail(value);
    }).catch(() => {
      if (session.isCurrent(token)) setThumbnail("");
    });
    return session.invalidate;
  }, [visible, deferred, loader, field, index, session, attempt]);
  if (deferred && thumbnail === "") return <button type="button" onClick={() => setAttempt(n => n + 1)}>重试缩略图</button>;
  const source = deferred ? thumbnail : src;
  return visible && source ? <Image src={source} decoding="async" alt={alt} preview={false} onClick={onClick} />
    : <span ref={placeholder} className="ant-image" aria-hidden />;
}
