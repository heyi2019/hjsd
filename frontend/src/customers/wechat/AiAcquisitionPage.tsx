import { ToolPageHeader } from "@/shared/ui/ToolPageHeader";
import "./AiAcquisitionPage.css";
import { Navigate, useLocation } from "react-router-dom";
import { useSession } from "@/shared/state/session";
import { WechatPanel } from "./WechatPanel";

export function AiAcquisitionPage() {
  const { can, dataOwnerKey } = useSession();
  const { search } = useLocation();
  if (!can("wechat.read")) return <Navigate to="/workbench" replace />;
  const requested = Number(new URLSearchParams(search).get("customer_id"));
  const customerId = Number.isSafeInteger(requested) && requested > 0 ? requested : undefined;
  return <section className="ui-stack ai-acquisition-page">
    <ToolPageHeader title="AI获客分析" parent="/workbench" parentLabel="工作台" />
    <WechatPanel key={`${dataOwnerKey}:${customerId ?? ""}`} initialCustomerId={customerId} />
  </section>;
}
