import { SavedProofEditor } from "@/shared/forms/evidence/SavedProofEditor";
import { useImageTapClose } from "@/shared/hooks/useImagePreview";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { EyeOutlined, PlayCircleOutlined, ReloadOutlined } from "@ant-design/icons";
import { Image, Spin } from "antd";
import { useEffect, useRef, useState } from "react";
import { FeatureModal } from "../../shared/ui/modals/FeatureModal";
import { attachmentsApi } from "../../shared/api/attachments.api";
import type { OrderAttachment } from "../../shared/api/types/order-events";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useSession, type Permission } from "../../shared/state/session";
import { ErrorBanner } from "../../shared/ui";
import "./ProofGallery.css";

type ProofFile = Pick<OrderAttachment, "id" | "file_name">;

type GalleryProps = {
  files?: ProofFile[] | null;
  entityType: "cashflow" | "reconciliation";
  entityId: string;
  permission: Permission;
  label?: string;
  editable?: boolean;
  onChanged?: () => void;
};

/** 只按真实流水号取附件。订单收支也允许拥有订单资金明细权限的用户查看。 */
export function CashflowProof({ number, studio, order, files, label, editable, onChanged }: {
  number?: string | null;
  studio?: boolean;
  order?: boolean;
  files?: ProofFile[] | null;
  label?: string;
  editable?: boolean;
  onChanged?: () => void;
}) {
  const { can } = useSession();
  if (!number) return <>—</>;
  const permission = studio ? "cashflow.read.studio" : order && can("finance.detail.read") ? "finance.detail.read" : "cashflow.read";
  // 缺少全量查看权限时忽略预载文件，由服务端逐个筛出本人可回看的凭证。
  if (!can("finance.read") || !can(permission)) {
    return <ProofList key={number} entityType="cashflow" entityId={number} label={label} editable={false} />;
  }
  return <ProofGallery entityType="cashflow" entityId={number} permission={permission} files={files} label={label} editable={editable} onChanged={onChanged} />;
}

export function ProofGallery(props: GalleryProps) {
  const { can } = useSession();
  if (!can(props.permission)) return null;
  if (props.entityType === "cashflow" && props.files?.length === 0) return <>—</>;
  if (props.files) return <ProofTiles files={props.files} label={props.label} editable={props.editable} onChanged={props.onChanged} />;
  return <ProofList key={props.entityType + ":" + props.entityId} {...props} />;
}

function ProofList({ entityType, entityId, editable, onChanged, label = "凭证" }: Pick<GalleryProps, "entityType" | "entityId" | "label" | "editable" | "onChanged">) {
  const [files, setFiles] = useState<OrderAttachment[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const session = useRequestSession(attempt);
  useEffect(() => {
    const token = session.start();
    void attachmentsApi.proofs(entityType, entityId).then(items => {
      if (session.isCurrent(token)) setFiles(items);
    }).catch(() => { if (session.isCurrent(token)) setFailed(true); });
  }, [entityType, entityId, attempt, session]);
  if (failed) return <LocalActionButton type="link" size="small" icon={<ReloadOutlined />}
    onRetry={event => { event.stopPropagation(); setFailed(false); setAttempt(value => value + 1); }}>重试</LocalActionButton>;
  if (!files.length && entityType === "cashflow") return <>—</>;
  return <ProofTiles files={files} label={label} editable={editable} onChanged={onChanged} />;
}

function ProofTiles({ files, label = "凭证", editable, onChanged }: Pick<GalleryProps, "label" | "editable" | "onChanged"> & { files: ProofFile[] }) {
  const [updates, setUpdates] = useState<Map<number, ProofFile | null>>(() => new Map());
  if (!files.some(file => !updates.has(file.id) || updates.get(file.id))) return <>—</>;
  return <span className="proof-gallery" onClick={event => event.stopPropagation()}>
    {files.map((original, index) => {
      const file = updates.has(original.id) ? updates.get(original.id) : original;
      return file && <span className="proof-gallery__item" key={original.id}>
        <ProofTile key={file.id} file={file} label={label + (index + 1)} />
        {editable === true && <SavedProofEditor key={"edit-" + file.id} file={file} onSaved={next => {
          setUpdates(previous => new Map(previous).set(original.id, next));
          onChanged?.();
        }} />}
      </span>;
    })}
  </span>;
}

function ProofTile({ file, label }: { file: ProofFile; label: string }) {
  const video = /\.(mp4|mov|webm)$/i.test(file.file_name);
  const tile = useRef<HTMLSpanElement>(null);
  const [thumb, setThumb] = useState<string>();
  const [preview, setPreview] = useState<string>();
  const action = useAsyncAction();
  const session = useRequestSession(file.id);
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
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const open = () => action.run(async () => {
    const token = session.current();
    const blob = await attachmentsApi.download(file.id);
    if (!session.isCurrent(token)) return;
    setPreview(URL.createObjectURL(blob));
  });
  const closeImage = () => {
    setPreview(undefined);
    tile.current?.querySelector("button")?.focus({ preventScroll: true });
  };
  const imageRender = useImageTapClose(closeImage);
  return <span ref={tile} className="proof-gallery__tile">
    <button type="button" className="proof-gallery__open"
      aria-label={(video ? "播放" : "放大查看") + label} title={file.file_name}
      disabled={action.pending} onClick={() => void open()}>
      {thumb && <img className="proof-gallery__thumb" src={thumb} alt="" />}
      <span className="proof-gallery__zoom">{action.pending ? <Spin size="small" /> : video
        ? <PlayCircleOutlined /> : <EyeOutlined />}</span>
    </button>
    {action.error && <ErrorBanner error={action.error} />}
    {preview && (video ? <FeatureModal presentation="notice" title={file.file_name} open footer={null}
      onCancel={() => setPreview(undefined)}><video controls playsInline src={preview} className="proof-gallery__player" /></FeatureModal>
      : <span hidden><Image src={preview} alt={label} preview={{ visible: true,
        imageRender,
        onVisibleChange: visible => { if (!visible) closeImage(); } }} /></span>)}
  </span>;
}
