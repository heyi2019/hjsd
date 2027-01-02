import { SavedProofThumbnail } from "@/shared/forms/evidence/SavedProofThumbnail";
import { SavedProofEditor } from "@/shared/forms/evidence/SavedProofEditor";
import { EvidencePreview } from "@/shared/forms/evidence/EvidencePreview";
import { AccountEvidenceVideo } from "@/shared/forms/evidence/AccountEvidenceVideo";
import { Space } from "antd";
import { FileTextOutlined } from "@ant-design/icons";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { downloadBlob } from "../../../shared/api/download";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useSession } from "../../../shared/state/session";
import { ErrorBanner, PermissionButton } from "../../../shared/ui";

export function OrderProofFiles({ orderNo, inline = false, editing = false }: { orderNo: string; inline?: boolean; editing?: boolean }) {
  const [files, setFiles] = useState<Awaited<ReturnType<typeof ordersApi.proofFiles>>>();
  const [preview, setPreview] = useState<{ orderNo: string; url: string; video: boolean }>();
  const currentUrl = useRef<string>();
  const releasePreview = () => {
    if (currentUrl.current) URL.revokeObjectURL(currentUrl.current);
    currentUrl.current = undefined;
  };
  useLayoutEffect(() => releasePreview, [orderNo]);
  useEffect(() => { setPreview(undefined); setFiles(undefined); }, [orderNo]);
  const action = useAsyncAction();
  const session = useRequestSession(orderNo);
  const load = () => action.run(async () => {
    const token = session.current();
    const result = await ordersApi.proofFiles(orderNo);
    if (session.isCurrent(token)) setFiles(result);
  });
  const { can } = useSession();
  const permission = (["order.read", "order.create", "order.event.post", "finance.read", "report.read"] as const).find(key => can(key));
  if (!permission) return null;
  const closePreview = () => { releasePreview(); setPreview(undefined); };
  const openFile = (file: NonNullable<typeof files>[number], mode: "image" | "video" | "download") => action.run(async () => {
    const token = session.current();
    const blob = await ordersApi.proofDownload(file.id);
    if (!session.isCurrent(token)) return;
    if (mode === "download") return downloadBlob(blob, file.file_name);
    const type = file.file_name.endsWith(".mov") ? "video/quicktime" : file.file_name.endsWith(".webm") ? "video/webm" : "video/mp4";
    releasePreview();
    const url = URL.createObjectURL(mode === "video" ? blob.slice(0, blob.size, type) : blob);
    currentUrl.current = url;
    setPreview({ orderNo, url, video: mode === "video" });
  });
  const trigger = <PermissionButton permission={permission} type={inline ? "link" : "default"}
    icon={<FileTextOutlined aria-hidden />} loading={action.pending} onClick={load}>查看业务凭证</PermissionButton>;
  const content = <Space wrap className={inline ? "h5-order-proof-files" : "order-detail__proof-actions"}>
    {!inline && trigger}
    {files?.length === 0 && <span>暂无业务凭证</span>}
    {files?.map(file => {
      const video = /\.(mp4|mov|webm)$/.test(file.file_name);
      return <Fragment key={file.id}>
        <span className="proof-gallery"><span className="proof-gallery__item">
          <SavedProofThumbnail file={file} label={(video ? "播放" : "预览") + file.file_name} pending={action.pending}
            onOpen={() => void openFile(file, video ? "video" : "image")} />
          {editing && (can("order.update") || can("order.event.post")) && <SavedProofEditor file={file} onSaved={() => { void load(); }} />}
        </span></span>
        {editing && !video && <PermissionButton permission={permission} disabled={action.pending}
          onClick={() => openFile(file, "download")}>下载{file.file_name}</PermissionButton>}
      </Fragment>;
    })}
    {preview?.orderNo === orderNo && (preview.video
      ? <AccountEvidenceVideo src={preview.url} onClose={closePreview} />
      : <EvidencePreview source={preview.url} onClose={closePreview} />)}
    <ErrorBanner error={action.error} />
  </Space>;
  return inline ? <>{trigger}{(files || action.error) && content}</> : content;
}
