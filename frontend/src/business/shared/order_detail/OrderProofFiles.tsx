import { AccountEvidenceVideo } from "../forms/AccountEvidenceVideo";
import { readImageDataUrl } from "../../../shared/lib/readImageDataUrl";
import { Space } from "antd";
import { FileTextOutlined } from "@ant-design/icons";
import { useState } from "react";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { downloadBlob } from "../../../shared/api/download";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useSession } from "../../../shared/state/session";
import { ErrorBanner, PermissionButton } from "../../../shared/ui";

export function OrderProofFiles({ orderNo, inline = false }: { orderNo: string; inline?: boolean }) {
  const [files, setFiles] = useState<Awaited<ReturnType<typeof ordersApi.proofFiles>>>();
  const [video, setVideo] = useState("");
  const action = useAsyncAction();
  const session = useRequestSession(orderNo);
  const load = () => action.run(async () => {
    const token = session.current();
    const result = await ordersApi.proofFiles(orderNo);
    if (session.isCurrent(token)) setFiles(result);
  });
  const { can } = useSession();
  const permission = (["order.create", "order.event.post", "finance.read", "report.read"] as const).find(key => can(key));
  if (!permission) return null;
  const trigger = <PermissionButton permission={permission} type={inline ? "link" : "default"}
    icon={inline ? <FileTextOutlined aria-hidden /> : undefined} loading={action.pending} onClick={load}>查看业务凭证</PermissionButton>;
  const content = <Space wrap className={inline ? "h5-order-proof-files" : undefined}>
    {!inline && trigger}
    {files?.length === 0 && <span>暂无业务凭证</span>}
    {files?.map(file => <PermissionButton permission={permission} key={file.id} disabled={action.pending} onClick={() => action.run(async () => {
      const token = session.current();
      const blob = await ordersApi.proofDownload(file.id);
      if (!session.isCurrent(token)) return;
      if (/\.(mp4|mov|webm)$/.test(file.file_name)) {
        const type = file.file_name.endsWith(".mov") ? "video/quicktime" : file.file_name.endsWith(".webm") ? "video/webm" : "video/mp4";
        const src = await readImageDataUrl(blob.slice(0, blob.size, type));
        if (session.isCurrent(token)) setVideo(src);
      } else downloadBlob(blob, file.file_name);
    })}>{/\.(mp4|mov|webm)$/.test(file.file_name) ? "播放" : "下载"}{file.file_name}</PermissionButton>)}
    {video && <AccountEvidenceVideo src={video} onClose={() => setVideo("")} />}
    <ErrorBanner error={action.error} />
  </Space>;
  return inline ? <>{trigger}{(files || action.error) && content}</> : content;
}
