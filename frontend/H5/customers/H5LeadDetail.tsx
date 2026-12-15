import { Descriptions } from "antd";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { useMemo, type ReactNode } from "react";
import { leadsApi } from "@/shared/api/customers.api";
import type { Lead } from "@/shared/api/types/customers";
import { usePartyDetail } from "@/customers/shared/usePartyDetail";
import { configurableLabel } from "@/shared/lib/optionSets";
import { operatorDisplayName } from "@/shared/lib/operatorDisplay";
import { MoneyText, StatusTag } from "@/shared/ui";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "@/shared/forms/configurable-field/display";
import type { OrderFormField } from "@/shared/api/types/forms";

export function H5LeadDetail({ id, parent, actions, fieldDefs }: { id: number; parent: string; actions: (row: Lead) => ReactNode; fieldDefs: OrderFormField[] }) {
  const selection = useMemo(() => ({ id }), [id]);
  const { detailData: row, detailLoading, detailError, loadDetail } = usePartyDetail(selection, leadsApi.get);
  return <H5DetailPage className="h5-customer-detail"
    title="需求详情" parent={parent} parentLabel="需求列表" action={row ? actions(row) : undefined}
    loading={detailLoading} error={detailError} onRetry={loadDetail} emptyText="未找到这条需求">
    {row &&
      <Descriptions column={1} bordered size="small">
        <Descriptions.Item label="需求编号"><CopyableValue inline label="需求编号" value={row.lead_no} /></Descriptions.Item>
        <Descriptions.Item label="客户">{row.customer_display_name || row.customer_id || "待关联客户"}</Descriptions.Item>
        <Descriptions.Item label="需求类型">{configurableLabel("LEAD_TYPE", row.request_type)}</Descriptions.Item>
        <Descriptions.Item label="预算">{row.budget == null ? "—" : <MoneyText value={row.budget} />}</Descriptions.Item>
        <Descriptions.Item label="需求目标">{row.target || "—"}</Descriptions.Item>
        <Descriptions.Item label="状态"><StatusTag status={row.status} optionSet="LEAD_STATUS" label={row.pending_conversion ? (row.customer_id ? "待关联订单" : "待关联客户") : undefined} /></Descriptions.Item>
        <Descriptions.Item label="创建操作人">{operatorDisplayName(row.creator_display_name)}</Descriptions.Item>
        <Descriptions.Item label="备注">{row.note || "—"}</Descriptions.Item>
        <Descriptions.Item label="关闭原因">{row.closed_reason || "—"}</Descriptions.Item>
        {buildFormExtraDisplay(row.extra_values, fieldDefs).map((item) => <Descriptions.Item key={item.key} label={`${item.label}${item.status === "deleted" ? "（已删除）" : item.status === "inactive" ? "（已停用）" : ""}`}>{formatExtraDisplayValue(item.value, fieldDefs.find((field) => field.field_key === item.key)?.options) || "未填写"}</Descriptions.Item>)}
      </Descriptions>}
  </H5DetailPage>;
}
