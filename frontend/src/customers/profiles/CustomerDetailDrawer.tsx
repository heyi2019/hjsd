import { OverlayTitle } from "@/shared/ui/OverlayTitle";
import { IdcardOutlined } from "@ant-design/icons";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Descriptions, Drawer, Spin, Typography } from "antd";
import { useNavigate } from "react-router-dom";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "../../shared/forms/configurable-field/display";
import { customersApi } from "../../shared/api/customers.api";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import type { Customer, CustomerBusiness, CustomerDetail, CustomerInstallment } from "../../shared/api/types/customers";
import type { OrderFormField } from "../../shared/api/types/forms";
import { useRecoverableQuery } from "../../shared/reload/useRecoverableQuery";
import { money } from "../../shared/lib/format";
import { orderTypeLabel } from "../../shared/lib/labels";
import { configurableLabel } from "../../shared/lib/optionSets";
import { useSession } from "../../shared/state/session";
import { DataTable, ErrorBanner, PermissionButton, PermissionGate, StatRow, StatusTag } from "../../shared/ui";
import type { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { CustomerWechatUids } from "./CustomerWechatUids";
import "@h5/customers/H5CustomerDetail.css";

export type CustomerDetailSelection = { id: number; row?: Customer };

export function CustomerDetailDrawer({
  selection,
  fieldDefs,
  fieldConfigResource,
  onClose,
  onRequestEdit,
  inline = false,
  parent = "/customers",
  renderActions,
}: {
  inline?: boolean;
  parent?: string;
  renderActions?: (row: Customer) => ReactNode;
  selection: CustomerDetailSelection | null;
  fieldDefs: OrderFormField[];
  fieldConfigResource: ReturnType<typeof useOrderFormConfig>;
  onClose: () => void;
  onRequestEdit: (target: Customer) => void;
}) {
  const mobile = useH5Viewport();
  const desktop = !mobile && !inline;
  const { can } = useSession();
  const showWechatUids = can("wechat.read");
  const columns = inline || !mobile ? 2 : 1;
  const navigate = useNavigate();
  const request = useRecoverableQuery(Boolean(selection));
  const [state, setState] = useState<{
    selection: CustomerDetailSelection;
    data: CustomerDetail | null;
    error: NormalizedError | null;
    loading: boolean;
  } | null>(null);
  const loadDetail = useCallback(async () => {
    if (!selection) return;
    const token = request.start();
    setState({ selection, data: null, error: null, loading: true });
    try {
      const data = await customersApi.detail(selection.id);
      if (request.isCurrent(token)) {
        if (!data?.customer || !data.overview || !Array.isArray(data.business) || !Array.isArray(data.installments)) {
          throw new Error("客户详情数据不完整，请重新加载");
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
  const detailTarget = selection?.row ?? detailData?.customer;
  const customer = detailData?.customer;
  const wechatAction = customer && (
    <PermissionGate permission="customer.read">
      <PermissionButton permission="wechat.read" onClick={() => { request.invalidate(); setState(null); onClose(); navigate(`/workbench/acquisition?customer_id=${customer.id}`); }}>
        查看关联微信
      </PermissionButton>
    </PermissionGate>
  );
  const content = customer ? (
          <>
            {desktop && <div className="customer-detail__heading">
              <h3 className="customer-detail__section-title">基本信息</h3>
              {wechatAction}
            </div>}
            <Descriptions className={inline ? "h5-customer-detail__basic" : undefined} column={columns} bordered size="small">
              <Descriptions.Item label="客户编号">{customer.customer_no}</Descriptions.Item>
              <Descriptions.Item label="名字">{desktop ? <strong>{customer.display_name}</strong> : customer.display_name}</Descriptions.Item>
              <Descriptions.Item label="联系人">{customer.contact_name || "-"}</Descriptions.Item>
              <Descriptions.Item label="手机">{customer.phone || "-"}</Descriptions.Item>
              <Descriptions.Item label="微信">{customer.wechat || "-"}</Descriptions.Item>
              {showWechatUids && (
                <Descriptions.Item label="微信 UID">
                  <CustomerWechatUids uids={customer.wechat_uids} />
                </Descriptions.Item>
              )}
              <Descriptions.Item label="QQ">{customer.qq || "-"}</Descriptions.Item>
              <Descriptions.Item label="状态">
                <StatusTag status={customer.status} optionSet="CUSTOMER_STATUS" />
              </Descriptions.Item>
              <Descriptions.Item label="创建操作人" span={showWechatUids ? columns : 1}>{operatorDisplayName(customer.creator_display_name)}</Descriptions.Item>
              <Descriptions.Item label="备注" span={columns}>{customer.note || "-"}</Descriptions.Item>
            </Descriptions>
            {!desktop && wechatAction}
            <h3 className="ui-title-spaced customer-detail__section-title">
              扩展字段
            </h3>
            {fieldConfigResource.error ? <ErrorBanner error={{ ...fieldConfigResource.error, message: `字段配置加载失败：${fieldConfigResource.error.message}` }} onRetry={fieldConfigResource.retry} retrying={fieldConfigResource.loading} /> : !fieldConfigResource.ready ? <div role="status">正在加载字段配置…</div> : (() => {
              const items = buildFormExtraDisplay(customer.extra_values, fieldDefs);
              if (items.length === 0) {
                return (
                  <Typography.Paragraph type="secondary">
                    {fieldDefs.length === 0
                      ? "未配置扩展字段；在「设置 › 表单字段 › 客户建档」新增自定义字段后，建档与详情会自动带出。"
                      : "无扩展字段值"}
                  </Typography.Paragraph>
                );
              }
              return (
                <Descriptions className={inline ? "h5-customer-detail__basic" : undefined} column={columns} bordered size="small">
                  {items.map((it) => (
                    <Descriptions.Item
                      key={it.key}
                      label={`${it.label}${it.status === "deleted" ? "（已删除）" : it.status === "inactive" ? "（已停用）" : ""}`}
                    >
                      {formatExtraDisplayValue(it.value, fieldDefs.find((field) => field.field_key === it.key)?.options) || "未填写"}
                    </Descriptions.Item>
                  ))}
                </Descriptions>
              );
            })()}
            {detailData ? (
              <>
                <h3 className="ui-title-spaced customer-detail__section-title">经营概览</h3>
                <StatRow
                  className={inline ? "h5-customer-detail__overview" : undefined}
                  items={[
                    { label: "关联订单", amount: detailData.overview.order_count, kind: "count" },
                    { label: "进行中订单", amount: detailData.overview.active_order_count, kind: "count" },
                    { label: "已完成订单", amount: detailData.overview.completed_order_count, kind: "count" },
                    { label: "累计利润", amount: detailData.overview.cumulative_profit, kind: "money" },
                    { label: "分期已收", amount: detailData.overview.installment_paid_total, kind: "money" },
                    { label: "分期应收", amount: detailData.overview.installment_receivable_total, kind: "money" },
                    { label: "剩余应收", amount: detailData.overview.installment_remaining_total, kind: "money", tone: "warn" },
                    { label: "逾期期数", amount: detailData.overview.overdue_period_count, kind: "count", tone: detailData.overview.overdue_period_count > 0 ? "warn" : "plain" },
                  ]}
                />
                <h3 className="ui-title-spaced customer-detail__section-title">关联订单</h3>
                <DataTable<CustomerBusiness>
                  className="h5-customer-detail__orders"
                  rowKey="order_id"
                  h5Summary={["order_no", "status", "roles", "profit", "trade_date"]}
                  columns={[
                    { title: "订单", dataIndex: "order_no" },
                    ...(!inline ? [{ title: "业务", render: (_value: unknown, row: CustomerBusiness) => orderTypeLabel(row.order_type) }] : []),
                    {
                      title: "角色",
                      dataIndex: "roles",
                      render: (_value, row) =>
                        row.roles
                          .map((role) => configurableLabel("ORDER_CUSTOMER_ROLE", role))
                          .join("、") || "-",
                    },
                    { title: "状态", dataIndex: "status", render: (_value, row) => <StatusTag status={row.status} optionSet="ORDER_STATUS" /> },
                    ...(inline ? [{ title: "利润", dataIndex: "profit", render: (value: string | null | undefined) => value == null ? "—" : money(value) }] : []),
                    { title: "日期", dataIndex: "trade_date" },
                  ]}
                  rows={detailData.business}
                  page={1}
                  pageSize={detailData.business.length || 1}
                  total={detailData.business.length}
                  onPageChange={() => undefined}
                  pagination={false}
                  emptyText="暂无关联订单"
               />
                <h3 className="ui-title-spaced customer-detail__section-title">分期收款</h3>
                <DataTable<CustomerInstallment>
                  h5Summary={["inst_no", "display_status", "remaining_amount", "overdue_periods"]}
                  columns={[
                    { title: "合约", dataIndex: "inst_no" },
                    { title: "订单", dataIndex: "order_no" },
                    { title: "状态", dataIndex: "display_status", render: (status: string) => <StatusTag status={status} optionSet="INSTALLMENT_STATUS" /> },
                    { title: "已收", align: "right", render: (_value, row) => `¥${money(row.paid_amount)}` },
                    { title: "剩余", dataIndex: "remaining_amount", align: "right", render: (_value, row) => `¥${money(row.remaining_amount)}` },
                    { title: "逾期", dataIndex: "overdue_periods", render: (_value, row) => row.overdue_periods > 0 ? `逾期 ${row.overdue_periods} 期` : "-" },
                  ]}
                  rows={detailData.installments}
                  page={1}
                  pageSize={detailData.installments.length || 1}
                  total={detailData.installments.length}
                  onPageChange={() => undefined}
                  pagination={false}
                  emptyText="暂无分期合约"
               />
              </>
            ) : null}
          </>
  ) : null;
  if (inline) return selection ? <H5DetailPage className="h5-customer-detail"
    loading={detailLoading} error={detailError} onRetry={loadDetail} emptyText="未找到这条客户"
    title="客户详情" parent={parent} parentLabel="客户列表" action={customer && <div className="h5-customer-detail__profile-actions">
      {customer.status === "ACTIVE" && <PermissionButton className="h5-customer-detail__edit" permission="customer.update" size="small" onClick={() => { request.invalidate(); setState(null); onRequestEdit(customer); }}>编辑</PermissionButton>}
      {renderActions?.(customer)}
    </div>}>
    {content}
  </H5DetailPage> : null;
  return (
      <Drawer
        rootClassName={mobile ? undefined : "customer-detail-drawer"}
        title={<OverlayTitle icon={<IdcardOutlined />}>{detailTarget ? `客户档案 · ${detailTarget.customer_no}` : "客户档案"}</OverlayTitle>}
        open={selection !== null}
        onClose={() => { request.invalidate(); setState(null); onClose(); }}
        width="min(720px, 100%)"
        destroyOnHidden
        extra={
          customer && customer.status === "ACTIVE" ? (
            <PermissionButton
              permission="customer.update"
              size="small"
              onClick={() => { request.invalidate(); setState(null); onRequestEdit(customer); }}
            >
              编辑
            </PermissionButton>
          ) : null
        }
      >
        {detailError ? <ErrorBanner error={detailError} onRetry={() => void loadDetail()} retrying={detailLoading} /> : detailLoading ? (
          <div role="status" aria-label="正在加载客户详情"><Spin /></div>
        ) : content}
      </Drawer>
  );
}
