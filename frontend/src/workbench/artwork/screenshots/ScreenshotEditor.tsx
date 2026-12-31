import { EvidencePreview } from "@/shared/forms/evidence/EvidencePreview";
import { useImagePreview } from "@/shared/hooks/useImagePreview";
import { useEffect, useState } from "react";
import { Alert, Image } from "antd";
import { PermissionButton } from "@/shared/ui";
import { ScreenshotOrder } from "./ScreenshotOrder";
import { useScreenshotDrag } from "./useScreenshotDrag";
import type { useScreenshotEditor } from "./useScreenshotEditor";

function thumbnailSource(file: File) {
  if (["image/png", "image/jpeg", "image/webp"].includes(file.type)) return file;
  if (file.type && file.type !== "application/octet-stream") return;
  const extension = /\.(png|jpe?g|webp)$/i.exec(file.name)?.[1].toLowerCase();
  if (!extension) return;
  // 只给本地缩略图补齐类型，上传仍使用原文件。
  return file.slice(0, file.size, "image/" + (extension === "jpg" ? "jpeg" : extension));
}

/** 每个选图独立持有预览地址，移除、提交清空或退出时随之释放。 */
function UploadPreview({ file, onMove }: { file: File; onMove?: (target: number) => void }) {
  const [open, setOpen] = useState(false);
  const drag = useScreenshotDrag(onMove);
  const [url, setUrl] = useState("");
  useEffect(() => {
    const source = thumbnailSource(file);
    if (!source) return;
    const src = URL.createObjectURL(source);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return url ? <>
    <button type="button" className="art-image-open" {...drag} draggable={onMove ? false : undefined}
      onClick={event => {
        drag.onClick?.(event);
        if (!event.defaultPrevented) setOpen(true);
      }}>
      <img draggable={false} src={url} alt={file.name} loading="lazy" decoding="async" />
    </button>
    {open && <EvidencePreview source={url} onClose={() => setOpen(false)} />}
  </> : null;
}

function StitchPreview({ result }: { result: Blob }) {
  const preview = useImagePreview();
  const [url, setUrl] = useState("");
  useEffect(() => {
    const src = URL.createObjectURL(result);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [result]);
  return url ? <section className="art-stitch-preview" aria-label="拼图预览">
    <Image src={url} alt="拼接后的长图" preview={{ ...preview, maxScale: 32 }} />
    <div><strong>拼图预览</strong><small>点击放大查看</small></div>
    <PermissionButton permission="artwork.use" type="primary" href={url} download="长拼图.png">下载长图</PermissionButton>
  </section> : null;
}

type Props = { editor: ReturnType<typeof useScreenshotEditor>; busy: boolean; paired: boolean };

export function ScreenshotEditor({ editor, busy, paired }: Props) {
  const { items, enabled, edit, move, result, pending, error, undo, redo } = editor;
  const sortable = enabled && items.length > 1;
  return <>
    {enabled && <>
      <div className="art-stitch-tools">
        <PermissionButton permission="artwork.use" aria-label="拼图" onClick={editor.generate} loading={pending}
          disabled={busy || !sortable || !!result} title="至少选择两张图片，按顺序在本机拼成长图">拼图</PermissionButton>
        <PermissionButton permission="artwork.use" disabled={busy || !undo} onClick={undo}>撤销上一步</PermissionButton>
        <PermissionButton permission="artwork.use" aria-label="重做" disabled={busy || !redo} onClick={redo}>重做</PermissionButton>
        <PermissionButton permission="artwork.use" disabled={busy || !items.length} onClick={() => edit([])}>清空图片</PermissionButton>
      </div>
      {sortable && <small>拖动图片、序号或点击箭头排序。拼图后调整顺序会自动更新预览。</small>}
      {pending && <div className="art-stitch-preview" role="status"><small>正在生成拼图…</small></div>}
      {error && <Alert type="error" message={error} />}
      {result && <StitchPreview result={result} />}
    </>}
    <div className="art-picks">{items.map((item, i) => <div key={item.key} data-art-order={sortable ? i : undefined}>
      {sortable && <ScreenshotOrder index={i} count={items.length} disabled={busy} onMove={to => move(i, to)} />}
      <UploadPreview file={item.file} onMove={sortable && !busy ? to => move(i, to) : undefined} />
      <small>{item.saved ? "已保存" : item.error ?? (item.id ? "已上传" : paired && !i ? "参考成品" : item.file.name)}</small>
      {(!paired || i || items.length === 1) ? <PermissionButton permission="artwork.use" size="small" aria-label={item.saved ? "收起" : "移除"} disabled={busy} onClick={() => edit(items.filter(x => x !== item))}>{item.saved ? "收起" : "移除"}</PermissionButton> : null}
    </div>)}</div>
  </>;
}
