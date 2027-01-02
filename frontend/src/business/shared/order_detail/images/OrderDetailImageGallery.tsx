import { mapEvidence } from "@/shared/forms/evidence/evidenceBatch";
import { DeleteOutlined, EditOutlined, EyeOutlined, PlusOutlined } from "@ant-design/icons";
import { Image, Space, Typography } from "antd";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useKeyedLatestRequest, useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useFileReadSignal } from "@/shared/hooks/useFileReadSignal";
import { readImageDataUrl } from "@/shared/lib/readImageDataUrl";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { EvidenceRemoveButton } from "@/shared/forms/evidence/EvidenceRemoveButton";
import "./OrderDetailImageGallery.css";
import { EvidenceAdd } from "@/shared/forms/evidence/EvidenceAdd";
import { HelpHint } from "@/shared/ui/HelpHint";
import { evidenceAccept, evidenceFileLimit, evidenceHint, isEvidenceVideo, readEvidence } from "@/shared/forms/evidence/accountEvidence";
import { EvidencePreview } from "@/shared/forms/evidence/EvidencePreview";
import { appMessage } from "@/shared/ui/appFeedback";
import { normalizeError } from "@/shared/api/client";
import { useImageOriginalLoader, type AccountImageField } from "./imageOriginalContext";

type OrderDetailImageGalleryProps = {
  images: string[];
  altPrefix: string;
  limit?: number;
  editing?: boolean;
  onChange?: (images: string[]) => void;
  ownerKey?: string | number | null;
  field?: AccountImageField;
  loadOriginal?: (index: number) => Promise<string>;
};

type ImageEntry = { id: number; src: string };

/** 详情只读图片统一展示：空值用短横线，有值展示缩略图并支持预览。 */
export function OrderDetailImageGallery({ images, altPrefix, limit = evidenceFileLimit, editing = false, onChange, ownerKey, field, loadOriginal }: OrderDetailImageGalleryProps) {
  const allowVideo = field === "secondary_images" || field === "wallet_realname_images";
  const isVideo = (src: string) => allowVideo && (isEvidenceVideo(src) || src.startsWith("deferred-video:"));
  const editKey = editing ? ownerKey ?? "editing" : null;
  const readSignal = useFileReadSignal(editKey, "parallel");
  const readFile = (file: File) => (allowVideo ? readEvidence : readImageDataUrl)(file, readSignal());
  const visibleImages = images.slice(0, limit);
  const [removeId, setRemoveId] = useState<number>();
  const [previewSource, setPreviewSource] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [imageError, setImageError] = useState("");
  const originalLoader = useImageOriginalLoader();
  const previewSession = useRequestSession(ownerKey);
  const previewTarget = useRef({ ownerKey, field, editing, images });
  const nextImageId = useRef(0);
  const currentImages = useRef<ImageEntry[] | null>(null);
  if (currentImages.current === null) currentImages.current = images.map((src) => ({ id: ++nextImageId.current, src }));
  const session = useRequestSession(editKey);
  const replacements = useKeyedLatestRequest<number>();
  useLayoutEffect(() => { setImageError(""); setRemoveId(undefined); }, [ownerKey, field, editing]);
  useLayoutEffect(() => {
    const previous = previewTarget.current;
    previewTarget.current = { ownerKey, field, editing, images };
    if (previous.ownerKey === ownerKey && previous.field === field && previous.editing === editing
        && previous.images.length === images.length && previous.images.every((src, index) => src === images[index])) return;
    previewSession.invalidate();
    setPreviewLoading(false);
    setPreviewSource("");
  }, [ownerKey, field, editing, images, previewSession]);
  useLayoutEffect(() => {
    const previous = currentImages.current;
    if (previous?.length === images.length && previous.every((entry, index) => entry.src === images[index])) return;
    const remaining = [...(previous ?? [])];
    currentImages.current = images.map((src) => {
      const index = remaining.findIndex((entry) => entry.src === src);
      return index >= 0 ? remaining.splice(index, 1)[0] : { id: ++nextImageId.current, src };
    });
  }, [images]);
  if (!editing && !visibleImages.length) return "-";

  const openPreview = async (index: number) => {
    setImageError("");
    if (allowVideo && isEvidenceVideo(visibleImages[index])) {
      previewSession.invalidate();
      setPreviewLoading(false);
      setPreviewSource(visibleImages[index]);
      return;
    }
    const version = previewSession.start();
    setPreviewLoading(true);
    try {
      const source = loadOriginal ? await loadOriginal(index)
        : !editing && field && originalLoader ? await originalLoader(field, index)
          : visibleImages[index];
      if (!previewSession.isCurrent(version)) return;
      setPreviewSource(source);
    } catch (error) {
      if (previewSession.isCurrent(version)) setImageError(normalizeError(error).message || "原图加载失败，请重试");
    } finally {
      if (previewSession.isCurrent(version)) setPreviewLoading(false);
    }
  };

  const appendImages = async (files: FileList | null) => {
    if (!files?.length) return;
    setImageError("");
    const token = session.current();
    const nextImages: string[] = [];
    let failed = 0;
    let attempted = 0;
    let firstError: unknown;
    const selected = Array.from(files);
    const signal = readSignal();
    while (attempted < selected.length && session.isCurrent(token)) {
      const slots = limit - (currentImages.current?.length ?? 0) - nextImages.length;
      if (slots <= 0) break;
      const batch = selected.slice(attempted, attempted + slots);
      const results = await mapEvidence(batch, signal, async file => {
        try {
          return { src: await readFile(file) };
        } catch (error) {
          return { error };
        }
      });
      if (!results || !session.isCurrent(token)) return;
      attempted += batch.length;
      for (const result of results) {
        if (result.src !== undefined) nextImages.push(result.src);
        else {
          failed += 1;
          firstError ??= result.error;
        }
      }
    }
    if (!session.isCurrent(token)) return;
    if (firstError instanceof RangeError) setImageError(firstError.message);
    else if (failed) setImageError(`${failed} 张图片读取失败，请重新选择`);
    const remaining = Math.max(0, limit - (currentImages.current?.length ?? 0));
    const omitted = files.length - attempted + Math.max(0, nextImages.length - remaining);
    if (omitted) appMessage.warning(allowVideo ? `最多添加 ${limit} 个文件，${omitted} 个未添加` : `最多添加 ${limit} 张图片，${omitted} 张未添加`);
    const added = nextImages.slice(0, remaining);
    if (added.length) {
      const next = [...(currentImages.current ?? []), ...added.map((src) => ({ id: ++nextImageId.current, src }))];
      currentImages.current = next;
      onChange?.(next.map((entry) => entry.src));
    }
  };

  const replaceImage = async (index: number, file: File | undefined) => {
    if (!file) return;
    setImageError("");
    const original = currentImages.current?.[index];
    if (!original) return;
    const token = session.current();
    const version = replacements.start(original.id);
    try {
      const data = await readFile(file);
      if (!session.isCurrent(token) || !replacements.isCurrent(original.id, version)) return;
      const currentIndex = currentImages.current?.findIndex((entry) => entry.id === original.id) ?? -1;
      if (currentIndex < 0) return;
      const nextImages = currentImages.current!.slice();
      nextImages[currentIndex] = { ...original, src: data };
      currentImages.current = nextImages;
      onChange?.(nextImages.map((entry) => entry.src));
    } catch (error) {
      if (session.isCurrent(token) && replacements.isCurrent(original.id, version)
          && currentImages.current?.some((entry) => entry.id === original.id)) {
        setImageError(error instanceof RangeError ? error.message : "图片读取失败，请重新选择");
      }
    }
  };

  const removeEntry = (id: number) => {
    const entries = currentImages.current ?? [];
    if (!entries.some(entry => entry.id === id)) return;
    replacements.invalidate(id);
    currentImages.current = entries.filter(entry => entry.id !== id);
    onChange?.(currentImages.current.map(entry => entry.src));
  };
  const upload = editing && images.length < limit ? (
    <label className={allowVideo ? "order-detail__evidence-add" : "order-detail__image-upload"}>
      {allowVideo ? <EvidenceAdd /> : <><PlusOutlined /><span>上传图片</span></>}
      <input
        className="order-detail__image-file-input"
        type="file"
        accept={allowVideo ? evidenceAccept : "image/*"}
        multiple
        aria-label={`上传${altPrefix}`}
        onChange={(event) => {
          void appendImages(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
    </label>
  ) : null;
  return (
    <>
      <EvidencePreview source={previewSource} onClose={() => setPreviewSource("")} />
      <Space wrap className="order-detail__image-gallery">
        {editing && allowVideo && <HelpHint label="凭证上传">{evidenceHint(limit)}</HelpHint>}
        {allowVideo && upload}
        {visibleImages.map((src, index) => (
          <span key={`${altPrefix}-${index}`} className={allowVideo ? "account-proof-tile" : "order-detail__image-card"}>
            {isVideo(src)
              ? <span className="account-evidence-caption">视频 {index + 1}</span>
              : <OrderThumbnail key={src.startsWith("deferred-image:") ? src : index} src={src} field={field} index={index} alt={`${altPrefix} ${index + 1}`} onClick={() => { if (!previewLoading) void openPreview(index); }} />}
            <span className="order-detail__image-actions">
              <button
                type="button"
                className="order-detail__image-action"
                aria-label={isVideo(src) ? `播放视频 ${index + 1}` : `预览${altPrefix} ${index + 1}`}
                disabled={previewLoading}
                onClick={() => void openPreview(index)}
              >
                {isVideo(src) ? "▶" : <EyeOutlined />}
              </button>
              {editing ? (
                <>
                  <label className="order-detail__image-action" title={`替换${altPrefix} ${index + 1}`}>
                    <EditOutlined />
                    <input
                      className="order-detail__image-file-input"
                      type="file"
                      accept={allowVideo ? evidenceAccept : "image/*"}
                      aria-label={`替换${altPrefix} ${index + 1}`}
                      onChange={(event) => {
                        void replaceImage(index, event.currentTarget.files?.[0]);
                        event.currentTarget.value = "";
                      }}
                    />
                  </label>
                  {allowVideo ? <EvidenceRemoveButton label={`删除${altPrefix} ${index + 1}`} onClick={() => {
                    const entry = currentImages.current?.[index];
                    if (entry) setRemoveId(entry.id);
                  }} /> : <button
                    type="button"
                    className="order-detail__image-action"
                    aria-label={`删除${altPrefix} ${index + 1}`}
                    onClick={() => {
                      const entry = currentImages.current?.[index];
                      if (entry) setRemoveId(entry.id);
                    }}
                  >
                    <DeleteOutlined />
                  </button>}
                </>
              ) : null}
            </span>
          </span>
        ))}
        {!allowVideo && upload}
        {editing && !allowVideo && !visibleImages.length ? <span className="order-detail__image-empty">暂无图片</span> : null}
      </Space>
      {editing && removeId !== undefined && <ConfirmDialog open danger title="移除附件" okText="确认移除"
        description="保存订单后，此附件将从账号资料中移除。" onCancel={() => setRemoveId(undefined)}
        onConfirm={async () => { removeEntry(removeId); setRemoveId(undefined); }} />}
      {imageError ? <div role="alert"><Typography.Text type="danger">{imageError}</Typography.Text></div> : null}
    </>
  );
}

// 新版按可视范围读取缩略图，旧响应和编辑中的本地图片只延迟解码。
function OrderThumbnail({ src, field, index, alt, onClick }: {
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
