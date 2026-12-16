import { Descriptions } from "antd";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { useMemo, type ReactNode } from "react";
import { leadsApi } from "@/shared/api/customers.api";
import type { Lead } from "@/shared/api/types/customers";
import { usePartyDetail } from "@/customers/shared/usePartyDetail";
import { configurableLabel } from "@/shared/lib/optionSets";
import { operatorDisplayName } from "@/shared/lib/operatorDisplay";
import { MoneyText } from "@/shared/ui";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import { PartyExtraFields } from "@/customers/shared/PartyExtraFields";
import { useOrderFormConfig } from "@/shared/forms/configurable-field/context";
import "../shared/H5CustomerDetail.css";

export function H5LeadDetail({ id, parent, status, actions }: {
  id: number;
  parent: string;
  status: (row: Lead) => ReactNode;
  actions: (row: Lead) => ReactNode;
}) {
  const selection = useMemo(() => ({ id }), [id]);
  const { detailData: row, detailLoading, detailError, loadDetail } = usePartyDetail(selection, leadsApi.get);
  const hasExtra = row?.extra_values && Object.keys(row.extra_values).length > 0;
  const fields = useOrderFormConfig(hasExtra ? "LEAD" : undefined);
  return <H5DetailPage className="h5-customer-detail"
    title="需求详情" parent={parent} parentLabel="需求列表" action={row ? actions(row) : undefined}
    loading={detailLoading} error={detailError} onRetry={loadDetail} emptyText="未找到这条需求">
    {row && <>
      <Descriptions column={1} bordered size="small">
        <Descriptions.Item label="需求编号"><CopyableValue inline label="需求编号" value={row.lead_no} /></Descriptions.Item>
        <Descriptions.Item label="客户">{row.customer_display_name || row.customer_id || "待关联客户"}</Descriptions.Item>
        <Descriptions.Item label="需求类型">{configurableLabel("LEAD_TYPE", row.request_type)}</Descriptions.Item>
        <Descriptions.Item label="预算"><MoneyText value={row.budget} yuan strong emptyText="—" /></Descriptions.Item>
        <Descriptions.Item label="需求目标">{row.target || "—"}</Descriptions.Item>
        <Descriptions.Item label="状态">{status(row)}</Descriptions.Item>
        <Descriptions.Item label="创建操作人">{operatorDisplayName(row.creator_display_name)}</Descriptions.Item>
        <Descriptions.Item label="备注">{row.note || "—"}</Descriptions.Item>
        <Descriptions.Item label="关闭原因">{row.closed_reason || "—"}</Descriptions.Item>
      </Descriptions>
      {hasExtra && <PartyExtraFields scopeLabel="客户需求" values={row.extra_values} resource={fields}
        fieldDefs={Object.values(fields.config).filter(field => field.is_custom)} columns={1} inline />}
    </>}
  </H5DetailPage>;
}
