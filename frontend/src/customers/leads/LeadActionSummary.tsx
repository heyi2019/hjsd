import { Descriptions } from "antd";
import type { Lead } from "../../shared/api/types/customers";
import "./LeadActionSummary.css";

export function LeadActionSummary({ lead, mobile }: { lead: Lead; mobile: boolean }) {
  if (!mobile) return (
    <dl className="lead-action-summary">
      <div><dt>需求编号</dt><dd>{lead.lead_no}</dd></div>
      <div><dt>需求客户</dt><dd>{lead.customer_display_name || lead.customer_id || "待关联客户"}</dd></div>
      <div><dt>需求目标</dt><dd>{lead.target || "—"}</dd></div>
    </dl>
  );
  return <Descriptions size="small" column={{ xs: 1, sm: 2 }} bordered>
    <Descriptions.Item label="需求编号">{lead.lead_no}</Descriptions.Item>
    <Descriptions.Item label="需求客户">{lead.customer_display_name || lead.customer_id || "待关联客户"}</Descriptions.Item>
    <Descriptions.Item label="需求目标" span="filled">{lead.target || "—"}</Descriptions.Item>
  </Descriptions>;
}
