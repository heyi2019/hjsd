import { OverlayTitle } from "@/shared/ui/OverlayTitle";
import { SolutionOutlined } from "@ant-design/icons";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Descriptions, Drawer, Spin, Typography } from "antd";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { counterpartiesApi } from "../../shared/api/customers.api";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import type { Counterparty } from "../../shared/api/types/customers";
import type { OrderFormField } from "../../shared/api/types/forms";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "../../shared/forms/configurable-field/display";
import { useRecoverableQuery } from "../../shared/reload/useRecoverableQuery";
import { money } from "../../shared/lib/format";
import { orderTypeLabel } from "../../shared/lib/labels";
import { configurableLabel, useOptionSetWithHistory } from "../../shared/lib/optionSets";
import { DataTable, ErrorBanner, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import type { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { PARTY_ROLE_LABEL } from "@/business/shared/order_detail/OrderDetail.shared";
import "@h5/customers/H5CustomerDetail.css";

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
  const mobile = useH5Viewport();
  const desktop = !mobile && !inline;
  useOptionSetWithHistory("SUPPLIER_SOURCE");
  const request = useRecoverableQuery(Boolean(selection));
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
      request.onFailure(token, err, loadDetail);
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
  const content = detailData ? (
          <>
          {desktop && <h3 className="customer-detail__section-title">基本信息</h3>}
          <Descriptions className={inline ? "h5-customer-detail__basic" : undefined} column={inline ? 2 : mobile ? 1 : 2} bordered size="small">
            <Descriptions.Item label="合作方编号">{detailData.counterparty_no}</Descriptions.Item>
            <Descriptions.Item label="名称">{desktop ? <strong>{detailData.display_name}</strong> : detailData.display_name}</Descriptions.Item>
            <Descriptions.Item label="类型">{configurableLabel("COUNTERPARTY_TYPE", detailData.type)}</Descriptions.Item>
            <Descriptions.Item label="合作方来源">{configurableLabel("SUPPLIER_SOURCE", detailData.source)}</Descriptions.Item>
            <Descriptions.Item label="联系人">{detailData.contact_name || "-"}</Descriptions.Item>
            <Descriptions.Item label="手机">{detailData.phone || "-"}</Descriptions.Item>
            <Descriptions.Item label="微信">{detailData.wechat || "-"}</Descriptions.Item>
            <Descriptions.Item label="QQ">{detailData.qq || "-"}</Descriptions.Item>
            {detailData.merged_into_no && <Descriptions.Item label="合并至">{detailData.merged_into_no}</Descriptions.Item>}
            <Descriptions.Item label="状态"><StatusTag status={detailData.status} optionSet="COUNTERPARTY_STATUS" /></Descriptions.Item>
            <Descriptions.Item label="创建操作人">{operatorDisplayName(detailData.creator_display_name)}</Descriptions.Item>
            <Descriptions.Item label="备注" span={inline ? 2 : mobile ? 1 : 2}>{detailData.note || "-"}</Descriptions.Item>
          </Descriptions>
          {desktop && detailData.overview && <h3 className="ui-title-spaced customer-detail__section-title">经营概览</h3>}
          {detailData.overview ? (
            <StatRow
              className={`counterparty-detail-stats${inline ? " h5-customer-detail__overview" : ""}`}
              items={[
                { label: "订单数", kind: "count", amount: detailData.overview.order_count, testId: "counterparty-detail-order-count" },
                { label: "累计利润", amount: detailData.overview.cumulative_profit, kind: "money", testId: "counterparty-detail-profit" },
              ]}
            />
          ) : null}
          <h3 className="ui-title-spaced customer-detail__section-title">成单明细</h3>
          <DataTable
            className={inline ? "h5-customer-detail__orders" : undefined}
            rowKey="order_id"
            h5Summary={["order_no", "status", "roles", "profit", "trade_date"]}
            columns={[
              { title: "订单", dataIndex: "order_no" },
              ...(!inline ? [{ title: "业务", render: (_value: unknown, row: NonNullable<Counterparty["orders"]>[number]) => orderTypeLabel(row.order_type) }] : []),
              ...(inline ? [{ title: "角色", dataIndex: "roles", render: (roles: string[]) => roles.map((role) => PARTY_ROLE_LABEL[role] ?? role).join("、") || "—" }] : []),
              { title: "状态", dataIndex: "status", render: (_value, row) => <StatusTag status={row.status} optionSet="ORDER_STATUS" /> },
              { title: "日期", dataIndex: "trade_date" },
              { title: "利润", dataIndex: "profit", align: "right", render: (_value, row) => inline && row.profit_recognized !== true ? "—" : money(row.profit) },
            ]}
            rows={detailData.orders ?? []}
            page={1}
            pageSize={detailData.orders?.length || 1}
            total={detailData.orders?.length ?? 0}
            onPageChange={() => undefined}
            pagination={false}
            emptyText="暂无成单明细"
          />
          <h3 className="ui-title-spaced customer-detail__section-title">扩展字段</h3>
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
              <Descriptions className={inline ? "h5-customer-detail__basic" : undefined} column={inline ? 2 : mobile ? 1 : 2} bordered size="small">
                {items.map((item) => (
                  <Descriptions.Item key={item.key} label={`${item.label}${item.status === "deleted" ? "（已删除）" : item.status === "inactive" ? "（已停用）" : ""}`}>
                    {formatExtraDisplayValue(item.value, fieldDefs.find((field) => field.field_key === item.key)?.options) || "未填写"}
                  </Descriptions.Item>
                ))}
              </Descriptions>
            );
          })()}
          </>
  ) : null;
  if (inline) return selection ? <H5DetailPage className="h5-customer-detail"
    loading={detailLoading} error={detailError} onRetry={loadDetail} emptyText="未找到这条合作方"
    title="合作方详情" parent={parent} parentLabel="合作方列表" action={detailData && detailData.status !== "MERGED" && <div className="h5-customer-detail__profile-actions h5-counterparty-detail__actions">{renderActions?.(detailData)}</div>}>
    {content}
  </H5DetailPage> : null;
  return (
      <Drawer
        rootClassName={mobile ? undefined : "customer-detail-drawer"}
        title={<OverlayTitle icon={<SolutionOutlined />}>{detailTarget ? `合作方档案 · ${detailTarget.counterparty_no}` : "合作方档案"}</OverlayTitle>}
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
        {detailError ? <ErrorBanner error={detailError} onRetry={() => void loadDetail()} retrying={detailLoading} /> : detailLoading ? (
          <div role="status" aria-label="正在加载合作方详情"><Spin /></div>
        ) : content}
      </Drawer>
  );
}
