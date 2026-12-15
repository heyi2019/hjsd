import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5PageHeader } from "@h5/shared/ui/H5Navigation";
import { ArrowLeftOutlined } from "@ant-design/icons";
import "./AiAcquisitionPage.css";
import { Link, Navigate, useLocation } from "react-router-dom";
import { useSession } from "@/shared/state/session";
import { WechatPanel } from "./WechatPanel";

export function AiAcquisitionPage() {
  const mobile = useH5Viewport();
  const { can, dataOwnerKey } = useSession();
  const { search } = useLocation();
  if (!can("wechat.read")) return <Navigate to="/workbench" replace />;
  const requested = Number(new URLSearchParams(search).get("customer_id"));
  const customerId = Number.isSafeInteger(requested) && requested > 0 ? requested : undefined;
  return <section className="ui-stack ai-acquisition-page">
    {mobile
      ? <H5PageHeader title="AI获客分析" parent="/workbench" parentLabel="工作台" />
      : <Link to="/workbench"><ArrowLeftOutlined aria-hidden />返回工作台</Link>}
    <WechatPanel key={`${dataOwnerKey}:${customerId ?? ""}`} initialCustomerId={customerId} />
  </section>;
}
