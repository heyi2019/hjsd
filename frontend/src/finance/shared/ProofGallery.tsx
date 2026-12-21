import { EyeOutlined, FileTextOutlined } from "@ant-design/icons";
import { Image, Spin, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import { FeatureModal } from "../../shared/ui/modals/FeatureModal";
import "./ProofGallery.css";
import { attachmentsApi } from "../../shared/api/attachments.api";
import type { OrderAttachment as AttachmentFile } from "../../shared/api/types/order-events";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useSession, type Permission } from "../../shared/state/session";
import { ErrorBanner, PermissionButton } from "../../shared/ui";

const VIDEO = /\.(mp4|mov|webm)$/i;

/**
 * 资金凭证查看入口：图片直接以缩略图展示，缩略图上是 antd Image 自带的放大眼睛；
 * 视频以文件按钮播放/下载。按实体类型 + 编号查附件，供流水、对账等明细复用。
 */
export function ProofGallery({
  entityType,
  entityId,
  permission = "finance.detail.read",
  label = "凭证",
}: {
  entityType: string;
  entityId: string;
  permission?: Permission;
  label?: string;
}) {
  const [files, setFiles] = useState<AttachmentFile[] | null>(null);
  const [open, setOpen] = useState(false);
  const [videoUrl, setVideoUrl] = useState<string>();
  const videoRef = useRef<string>();
  const action = useAsyncAction();
  const session = useRequestSession(`${entityType}:${entityId}`);
  const { can } = useSession();
  const allowed = can(permission) || can("finance.read") || can("finance.detail.read");
  const releaseVideo = () => {
    if (videoRef.current) URL.revokeObjectURL(videoRef.current);
    videoRef.current = undefined;
  };
  useEffect(() => releaseVideo, [entityId]);
  useEffect(() => { setFiles(null); setOpen(false); }, [entityType, entityId]);

  const load = () => action.run(async () => {
    const token = session.current();
    const items = await attachmentsApi.list(entityType, entityId);
    if (session.isCurrent(token)) setFiles(items);
  });

  const openGallery = () => {
    setOpen(true);
    if (files === null) void load();
  };

  const play = (file: AttachmentFile) => action.run(async () => {
    const token = session.current();
    const blob = await attachmentsApi.download(file.id);
    if (!session.isCurrent(token)) return;
    releaseVideo();
    const type = file.file_name.endsWith(".mov") ? "video/quicktime"
      : file.file_name.endsWith(".webm") ? "video/webm" : "video/mp4";
    const url = URL.createObjectURL(blob.slice(0, blob.size, type));
    videoRef.current = url;
    setVideoUrl(url);
  });

  if (!allowed) return null;
  const images = (files ?? []).filter((file) => !VIDEO.test(file.file_name));
  const videos = (files ?? []).filter((file) => VIDEO.test(file.file_name));

  return (
    <>
      <PermissionButton
        permission={permission}
        type="link"
        size="small"
        icon={<EyeOutlined aria-hidden />}
        loading={action.pending && files === null}
        onClick={openGallery}
      >{label}</PermissionButton>
      <FeatureModal presentation="notice" open={open} footer={null} onCancel={() => { setOpen(false); setVideoUrl(undefined); }}
        title={`业务凭证 · ${entityId}`} destroyOnClose>
        <ErrorBanner error={action.error} />
        {!files && !action.error ? <Spin /> : null}
        {files?.length === 0 ? <Typography.Text type="secondary">暂无凭证</Typography.Text> : null}
        <Image.PreviewGroup>
          <div className="proof-gallery__grid">
            {images.map((file) => <ImageThumb key={file.id} file={file} />)}
          </div>
        </Image.PreviewGroup>
        {videos.map((file) => (
          <div key={file.id} className="proof-gallery__video">
            <PermissionButton permission={permission} type="link" size="small"
              icon={<FileTextOutlined aria-hidden />} onClick={() => void play(file)}>{file.file_name}</PermissionButton>
          </div>
        ))}
        {videoUrl ? <video controls playsInline src={videoUrl} className="proof-gallery__player" /> : null}
      </FeatureModal>
    </>
  );
}

function ImageThumb({ file }: { file: AttachmentFile }) {
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState(false);
  const loaded = useRef(false);
  useEffect(() => {
    let revoked = false;
    if (loaded.current) return;
    loaded.current = true;
    attachmentsApi.download(file.id).then((blob) => {
      if (revoked) return;
      setUrl(URL.createObjectURL(blob));
    }).catch(() => { if (!revoked) setError(true); });
    return () => { revoked = true; };
  }, [file.id]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  if (error) return <Typography.Text type="secondary">{file.file_name}（加载失败）</Typography.Text>;
  if (!url) return <Spin />;
  return <Image className="proof-gallery__thumb" src={url} alt={file.file_name} width={120} height={120} />;
}
