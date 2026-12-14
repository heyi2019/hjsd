import { Space } from "antd";
import { useState } from "react";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { downloadBlob } from "../../../shared/api/download";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import { useSession } from "../../../shared/state/session";
import { ErrorBanner, PermissionButton } from "../../../shared/ui";

export function OrderProofFiles({ orderNo }: { orderNo: string }) {
  const [files, setFiles] = useState<Awaited<ReturnType<typeof ordersApi.proofFiles>>>();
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
  return <Space wrap>
    <PermissionButton permission={permission} loading={action.pending} onClick={load}>查看业务凭证</PermissionButton>
    {files?.length === 0 && <span>暂无业务凭证</span>}
    {files?.map(file => <PermissionButton permission={permission} key={file.id} disabled={action.pending} onClick={() => action.run(async () => {
      const token = session.current();
      const blob = await ordersApi.proofDownload(file.id);
      if (session.isCurrent(token)) downloadBlob(blob, file.file_name);
    })}>下载{file.file_name}</PermissionButton>)}
    <ErrorBanner error={action.error} />
  </Space>;
}
