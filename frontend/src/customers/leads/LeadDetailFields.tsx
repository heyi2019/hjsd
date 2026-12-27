import { LeadFollowupHistory } from "./LeadFollowupHistory";
import { LeadOrderReference } from "./LeadOrderField";
import { Descriptions } from "antd";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import type { Lead } from "@/shared/api/types/customers";
import { configurableLabel } from "@/shared/lib/options/optionSets";
import { operatorDisplayName } from "@/shared/lib/operatorDisplay";
import { MoneyText } from "@/shared/ui";
import { PartyExtraFields } from "@/customers/shared/fields/PartyExtraFields";
import { useOrderFormConfig } from "@/shared/forms/configurable-field/context";
import type { ReactNode } from "react";

export function pendingLeadLabel(row: Lead) {
  if (!row.pending_conversion) return undefined;
  if (row.pending_order_hidden) return "待核对原订单";
  if (!row.customer_id) return "待关联客户";
  return row.converted_order_no ? "待确认转单" : "待关联订单";
}

export function LeadDetailFields({ row, status, customerId }: { customerId?: number; row: Lead; status: (row: Lead) => ReactNode }) {
  const hasExtra = row?.extra_values && Object.keys(row.extra_values).length > 0;
  const fields = useOrderFormConfig(hasExtra ? "LEAD" : undefined);
  return <>
      <Descriptions column={1} bordered size="small">
        <Descriptions.Item label="需求编号"><CopyableValue inline label="需求编号" value={row.lead_no} /></Descriptions.Item>
        <Descriptions.Item label="客户">{row.customer_display_name || row.customer_id || "待关联客户"}</Descriptions.Item>
        <Descriptions.Item label="需求类型">{configurableLabel("LEAD_TYPE", row.request_type)}</Descriptions.Item>
        <Descriptions.Item label="预算"><MoneyText value={row.budget} yuan strong emptyText="—" /></Descriptions.Item>
        <Descriptions.Item label="需求目标">{row.target || "—"}</Descriptions.Item>
        <Descriptions.Item label="状态">{status(row)}</Descriptions.Item>
        {row.converted_order_no && <Descriptions.Item label="关联订单"><LeadOrderReference lead={row} /></Descriptions.Item>}
        <Descriptions.Item label="跟进人">{row.followup_user_name || "未指定"}</Descriptions.Item>
        <Descriptions.Item label="下次跟进日期">{row.next_followup_date ? <time dateTime={row.next_followup_date}>{row.next_followup_date}</time> : "未安排"}</Descriptions.Item>
        <Descriptions.Item label="创建操作人">{operatorDisplayName(row.creator_display_name)}</Descriptions.Item>
        <Descriptions.Item label="备注">{row.note || "—"}</Descriptions.Item>
        <Descriptions.Item label="关闭原因">{row.closed_reason || "—"}</Descriptions.Item>
      </Descriptions>
      <LeadFollowupHistory id={row.id} customerId={customerId} />
      {hasExtra && <PartyExtraFields scopeLabel="客户需求" values={row.extra_values} resource={fields}
        fieldDefs={Object.values(fields.config).filter(field => field.is_custom)} columns={1} inline />}
    </>;
}
