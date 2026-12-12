import { Descriptions, Spin } from "antd";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { leadsApi } from "@/shared/api/customers.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import type { Lead } from "@/shared/api/types/customers";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { configurableLabel } from "@/shared/lib/optionSets";
import { operatorDisplayName } from "@/shared/lib/operatorDisplay";
import { ErrorBanner, MoneyText, StatusTag } from "@/shared/ui";
import { H5PageHeader } from "@h5/shared/ui/H5Navigation";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "@/shared/forms/configurable-field/display";
import type { OrderFormField } from "@/shared/api/types/forms";

export function H5LeadDetail({ id, parent, actions, fieldDefs }: { id: number; parent: string; actions: (row: Lead) => ReactNode; fieldDefs: OrderFormField[] }) {
  const request = useRecoverableQuery(true);
  const [state, setState] = useState<{ row: Lead | null; error: NormalizedError | null; loading: boolean }>({ row: null, error: null, loading: true });
  const load = useCallback(async () => {
    const token = request.start();
    setState({ row: null, error: null, loading: true });
    try {
      const row = await leadsApi.get(id);
      if (request.isCurrent(token)) setState({ row, error: null, loading: false });
    } catch (error) {
      request.onFailure(token, error, load);
      if (request.isCurrent(token)) setState({ row: null, error: normalizeError(error), loading: false });
    }
  }, [id, request]);
  useEffect(() => { void load(); return request.invalidate; }, [load, request]);
  const row = state.row;
  return <section className="h5-customer-detail h5-drilldown-page">
    <H5PageHeader title="需求详情" parent={parent} parentLabel="需求列表" action={row ? actions(row) : undefined} />
    {state.error ? <ErrorBanner error={state.error} onRetry={() => void load()} /> : state.loading ? <Spin aria-label="正在加载需求详情" /> : row &&
      <Descriptions column={1} bordered size="small">
        <Descriptions.Item label="需求编号">{row.lead_no}</Descriptions.Item>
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
  </section>;
}
