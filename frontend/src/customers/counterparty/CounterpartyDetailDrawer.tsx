import { MobilePageHeader } from "@h5/shared/ui/MobileNavigation";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { useMobileViewport } from "@h5/shared/hooks/useMobileViewport";
import { Descriptions, Drawer, Spin, Typography } from "antd";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { counterpartiesApi } from "../../shared/api/customers.api";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import type { Counterparty } from "../../shared/api/types/customers";
import type { OrderFormField } from "../../shared/api/types/forms";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "../../shared/forms/configurable-field/display";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { money } from "../../shared/lib/format";
import { orderTypeLabel } from "../../shared/lib/labels";
import { configurableLabel } from "../../shared/lib/optionSets";
import { DataTable, ErrorBanner, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import type { useOrderFormConfig } from "../../shared/forms/configurable-field/context";

export type CounterpartyDetailSelection = { id: number; row?: Counterparty };

export function CounterpartyDetailDrawer({ selection, fieldDefs, fieldConfigResource, onClose, onRequestEdit, inline = false, parent = "/customers", renderActions }: {
  inline?: boolean;
  parent?: string;
  renderActions?: (row: Counterparty) => ReactNode;
  selection: CounterpartyDetailSelection | null;
  fieldDefs: OrderFormField[];
  fieldConfigResource: ReturnType<typeof useOrderFormConfig>;
  onClose: () => void;
  onRequestEdit: (target: Counterparty) => void;
}) {
  const mobile = useMobileViewport();
  const request = useLatestRequest();
  const [state, setState] = useState<{
    selection: CounterpartyDetailSelection;
    data: Counterparty | null;
    error: NormalizedError | null;
    loading: boolean;
  } | null>(null);
  const loadDetail = useCallback(async () => {
    if (!selection) return;
    const token = request.start();
    setState({ selection, data: null, error: null, loading: true });
    try {
      const data = await counterpartiesApi.get(selection.id);
      if (request.isCurrent(token)) {
        if (!data || typeof data !== "object" || data.id !== selection.id) {
          throw new Error("合作方详情数据不完整，请重新加载");
        }
        setState({ selection, data, error: null, loading: false });
      }
    } catch (err) {
      if (request.isCurrent(token)) setState({ selection, data: null, error: normalizeError(err), loading: false });
    }
  }, [selection, request]);
  useEffect(() => {
    if (!selection) return;
    void loadDetail();
    return request.invalidate;
  }, [selection, loadDetail, request]);

  const current = state?.selection === selection ? state : null;
  const detailData = current?.data ?? null;
  const detailError = current?.error ?? null;
  const detailLoading = Boolean(selection) && (!current || current.loading);
  const detailTarget = detailData ?? selection?.row;
  const content = (<>
        {detailError ? <ErrorBanner error={detailError} onRetry={() => void loadDetail()} retrying={detailLoading} /> : detailLoading ? (
          <div role="status" aria-label="正在加载合作方详情"><Spin /></div>
        ) : detailData ? (
          <>
          <Descriptions column={mobile ? 1 : 2} bordered size="small">
            <Descriptions.Item label="合作方编号">{detailData.counterparty_no}</Descriptions.Item>
            <Descriptions.Item label="名称">{detailData.display_name}</Descriptions.Item>
            <Descriptions.Item label="类型">{configurableLabel("COUNTERPARTY_TYPE", detailData.type)}</Descriptions.Item>
            <Descriptions.Item label="联系人">{detailData.contact_name || "-"}</Descriptions.Item>
            <Descriptions.Item label="手机">{detailData.phone || "-"}</Descriptions.Item>
            <Descriptions.Item label="微信">{detailData.wechat || "-"}</Descriptions.Item>
            <Descriptions.Item label="QQ">{detailData.qq || "-"}</Descriptions.Item>
            <Descriptions.Item label="状态"><StatusTag status={detailData.status} optionSet="COUNTERPARTY_STATUS" /></Descriptions.Item>
            <Descriptions.Item label="创建操作人" span={mobile ? 1 : 2}>{operatorDisplayName(detailData.creator_display_name)}</Descriptions.Item>
            <Descriptions.Item label="备注" span={mobile ? 1 : 2}>{detailData.note || "-"}</Descriptions.Item>
          </Descriptions>
          {detailData.overview ? (
            <StatRow
              className="counterparty-detail-stats"
              items={[
                { label: "订单数", kind: "count", amount: detailData.overview.order_count, testId: "counterparty-detail-order-count" },
                { label: "累计利润", amount: detailData.overview.cumulative_profit, kind: "money", testId: "counterparty-detail-profit" },
              ]}
            />
          ) : null}
          <Typography.Title level={5} className="ui-title-spaced">成单明细</Typography.Title>
          <DataTable
            rowKey="order_id"
            mobileSummary={["order_no", "status", "trade_date", "profit"]}
            columns={[
              { title: "订单", dataIndex: "order_no" },
              { title: "业务", render: (_value, row) => orderTypeLabel(row.order_type) },
              { title: "角色", render: (_value, row) => row.roles.map((role) => configurableLabel("COUNTERPARTY_TYPE", role)).join("、") || "-" },
              { title: "状态", dataIndex: "status", render: (_value, row) => <StatusTag status={row.status} optionSet="ORDER_STATUS" /> },
              { title: "日期", dataIndex: "trade_date" },
              { title: "利润", dataIndex: "profit", render: (_value, row) => money(row.profit) },
            ]}
            rows={detailData.orders ?? []}
            page={1}
            pageSize={detailData.orders?.length || 1}
            total={detailData.orders?.length ?? 0}
            onPageChange={() => undefined}
            pagination={false}
            emptyText="暂无成单明细"
          />
          <Typography.Title level={5} className="ui-title-spaced">扩展字段</Typography.Title>
          {fieldConfigResource.error ? <ErrorBanner error={{ ...fieldConfigResource.error, message: `字段配置加载失败：${fieldConfigResource.error.message}` }} onRetry={fieldConfigResource.retry} retrying={fieldConfigResource.loading} /> : !fieldConfigResource.ready ? <div role="status">正在加载字段配置…</div> : (() => {
            const items = buildFormExtraDisplay(detailData.extra_values, fieldDefs);
            if (items.length === 0) {
              return (
                <Typography.Paragraph type="secondary">
                  {fieldDefs.length === 0 ? "未配置扩展字段；在「设置 › 表单字段 › 合作方建档」新增自定义字段后，建档与详情会自动带出。" : "无扩展字段值"}
                </Typography.Paragraph>
              );
            }
            return (
              <Descriptions column={mobile ? 1 : 2} bordered size="small">
                {items.map((item) => (
                  <Descriptions.Item key={item.key} label={`${item.label}${item.status === "deleted" ? "（已删除）" : item.status === "inactive" ? "（已停用）" : ""}`}>
                    {formatExtraDisplayValue(item.value, fieldDefs.find((field) => field.field_key === item.key)?.options) || "未填写"}
                  </Descriptions.Item>
                ))}
              </Descriptions>
            );
          })()}
          </>
        ) : null}
  </>);
  if (inline) return selection ? <section className="mobile-customer-detail mobile-drilldown-page">
    <MobilePageHeader title="合作方详情" parent={parent} parentLabel="合作方列表" />
    {detailData && <div className="mobile-customer-detail__actions">{renderActions?.(detailData)}</div>}
    {content}
  </section> : null;
  return (
      <Drawer
        title={detailTarget ? `合作方档案 · ${detailTarget.counterparty_no}` : "合作方档案"}
        open={selection !== null}
        onClose={() => { request.invalidate(); setState(null); onClose(); }}
        width="min(640px, 100%)"
        destroyOnHidden
        extra={
          detailData && detailTarget && detailTarget.status === "ACTIVE" ? (
            <PermissionButton
              permission="counterparty.manage"
              size="small"
              onClick={() => { request.invalidate(); setState(null); onRequestEdit(detailTarget); }}
            >
              编辑
            </PermissionButton>
          ) : null
        }
      >
        {content}
      </Drawer>
  );
}
