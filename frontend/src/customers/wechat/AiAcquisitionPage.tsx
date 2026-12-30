import { DetailLoading } from "@/shared/ui/PageLoading";
import { ToolPageHeader } from "@/shared/ui/ToolPageHeader";
import "./AiAcquisitionPage.css";
import { Navigate, useLocation } from "react-router-dom";
import { useSession } from "@/shared/state/session";
import { WechatPanel } from "./WechatPanel";

import { useMemo } from "react";
import { ErrorBanner } from "@/shared/ui";
import { wechatApi } from "@/shared/api/wechat.api";
import { usePartyDetail } from "../shared/detail/usePartyDetail";

async function fetchConversation(id: number, signal: AbortSignal) {
  const data = await wechatApi.list({ conversation_id: id, offset: 0, limit: 1 }, signal);
  const row = data.items.find(item => item.id === id);
  if (!row) throw new Error("原会话不存在或无查看权限");
  return row;
}

function SourceConversation({ id, customerId }: { id: number; customerId?: number }) {
  const selection = useMemo(() => ({ id }), [id]);
  const { detailData, detailError, loadDetail } = usePartyDetail(selection, fetchConversation);
  if (detailError) return <ErrorBanner error={detailError} onRetry={loadDetail} />;
  if (!detailData) return <DetailLoading message="正在打开原会话…" />;
  return <WechatPanel initialCustomerId={customerId} initialConversation={detailData} />;
}

export function AiAcquisitionPage() {
  const { can, dataOwnerKey } = useSession();
  const { search } = useLocation();
  if (!can("wechat.read")) return <Navigate to="/workbench" replace />;
  const requested = Number(new URLSearchParams(search).get("customer_id"));
  const customerId = Number.isSafeInteger(requested) && requested > 0 ? requested : undefined;
  const source = Number(new URLSearchParams(search).get("conversation_id"));
  return <section className="ui-stack ai-acquisition-page">
    <ToolPageHeader title="AI获客分析" parent="/workbench" parentLabel="工作台" />
    {Number.isSafeInteger(source) && source > 0
      ? <SourceConversation key={`${dataOwnerKey}:${customerId}:${source}`} id={source} customerId={customerId} />
      : <WechatPanel key={`${dataOwnerKey}:${customerId ?? ""}`} initialCustomerId={customerId} />}
  </section>;
}
