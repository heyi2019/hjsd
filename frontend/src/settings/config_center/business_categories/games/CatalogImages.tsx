import { useImagePreview } from "@/shared/hooks/useImagePreview";
import { HelpHint } from "@/shared/ui/HelpHint";
import "./CatalogImages.css";
import { ListPagination } from "@/shared/ui/lists/ListPagination";
import { PictureOutlined } from "@ant-design/icons";
import { Image, Space } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useCallback, useEffect, useRef, useState } from "react";
import { captureApiSession } from "@/shared/api/client";
import { gameCatalogApi, type CatalogEntry } from "@/shared/api/gameCatalog.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { ConfirmButton, ErrorBanner, PermissionButton } from "@/shared/ui";

function CatalogPreview({ id }: { id: number }) {
  const anchor = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (visible || !anchor.current) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setVisible(true);
    }, { rootMargin: "160px 0px" });
    observer.observe(anchor.current);
    return () => observer.disconnect();
  }, [visible]);
  return visible ? <CatalogImage id={id} /> : <small ref={anchor} className="game-catalog__preview-placeholder">加载参考图…</small>;
}

function CatalogImage({ id }: { id: number }) {
  const preview = useImagePreview();
  const pending = useRef<AbortController>();
  useEffect(() => () => pending.current?.abort(), [id]);
  const load = useCallback(() => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    return gameCatalogApi.image(id, request.signal);
  }, [id]);
  const { data, error, loading, reload } = useSettingsResource(load);
  const [src, setSrc] = useState("");
  useEffect(() => {
    if (!data) return;
    const url = URL.createObjectURL(data);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [data]);
  if (error) return <ErrorBanner error={error} retrying={loading} onRetry={() => void reload()} />;
  return src ? <Image preview={preview} src={src} width={144} alt={`参考图 ${id}`} /> : <small>加载参考图…</small>;
}

export function CatalogImages({ entry, title, onPending, back, changed, onDirty }: {
  entry: CatalogEntry; title: string; onPending: (busy: boolean) => void;
  onDirty: (dirty: boolean) => void; back: () => void; changed: (images: number[]) => void;
}) {
  const session = useRequestSession(entry.id);
  const action = useAsyncAction();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [total, setTotal] = useState(0);
  const images = entry.reference_images ?? [];
  const mobile = useH5Viewport();
  const [page, setPage] = useState(1);
  const pageSize = 6;
  const current = Math.min(page, Math.max(1, Math.ceil(images.length / pageSize)));
  const heading = `${title} · 参考图（${images.length}）`;

  async function write(remove?: number) {
    await action.run(async () => {
      const token = session.start();
      const auth = captureApiSession();
      onPending(true);
      try {
        if (remove !== undefined) {
          await gameCatalogApi.removeImage(remove);
          if (session.isCurrent(token) && auth()) changed(images.filter(id => id !== remove));
          return;
        }
        if (files.some(file => file.size > 20 * 1024 * 1024)) throw new Error("单张参考图不能超过 20 MB");
        if (files.some(file => !["image/png", "image/jpeg", "image/webp"].includes(file.type))) throw new Error("请选择 JPG、PNG 或 WebP 图片");
        const saved = new Set(images);
        for (const file of files) {

          if (!session.isCurrent(token) || !auth()) return;
          const id = await gameCatalogApi.upload(entry.id, file);
          if (!session.isCurrent(token) || !auth()) return;
          saved.add(id);
          changed([...saved]);
          setFiles(pending => pending.slice(1));
        }
        if (session.isCurrent(token) && auth()) {
          onDirty(false);
          setPage(Math.max(1, Math.ceil(saved.size / pageSize)));
          if (input.current) input.current.value = "";
        }
      } finally {
        if (session.isCurrent(token)) onPending(false);
      }
    });
  }

  const picker = <input type="file" ref={input} disabled={action.pending} aria-label="选择参考图" multiple
    accept="image/jpeg,image/png,image/webp" onChange={e => {
      const selection = Array.from(e.target.files ?? []);
      setFiles(selection);
      setTotal(selection.length);
      onDirty(selection.length > 0);
      action.clearError();
      e.target.value = "";
    }} />;
  const headingWithHelp = <HelpHint label="参考图" text={heading}>同一资料的重复图片只保留一份。</HelpHint>;
  return <div className="ui-stack">
    {mobile ? <strong>{headingWithHelp}</strong> : <h2 className="ui-card-heading">{headingWithHelp}</h2>}
    <small>支持多张 JPG、PNG、WebP 静态图片，单张不超过 20 MB。</small>
    <Space wrap>
      <label className="game-catalog__upload ui-file-picker">
        <PictureOutlined aria-hidden />选择参考图{picker}
      </label>
      <span className="game-catalog__files" role="status">
        {files.length > 1 ? `已选 ${files.length} 张图片` : files[0]?.name ?? "未选择图片"}
      </span>
      <PermissionButton permission="order-type.manage" type="primary" loading={action.pending}
        disabled={!files.length} onClick={() => void write()}>上传参考图</PermissionButton>
      <PermissionButton permission="order-type.manage" disabled={action.pending} onClick={back}>返回资料库</PermissionButton>
    </Space>
    {total > 0 && <small role="status">已上传 {total - files.length}/{total} 张{action.error && files.length > 0 ? "，再次上传只处理剩余图片" : ""}</small>}
    <ErrorBanner error={action.error} />
    <Space wrap align="start">
      {images.slice((current - 1) * pageSize, current * pageSize).map(id => <Space key={id} direction="vertical">
        <CatalogPreview id={id} />
        <ConfirmButton permission="order-type.manage" title="移除这张参考图？" danger
          disabled={action.pending} onConfirm={() => write(id)}>移除参考图</ConfirmButton>
      </Space>)}
    </Space>
    {images.length > pageSize && <ListPagination aria-label="参考图分页" current={current} pageSize={pageSize}
      total={images.length} onChange={setPage} showSizeChanger={false} />}
  </div>;
}
