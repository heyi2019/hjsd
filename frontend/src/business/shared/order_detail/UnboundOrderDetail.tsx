import { OrderDetailAllocationSection } from "./OrderDetailAllocationSection";
import { DetailLoading } from "@/shared/ui/PageLoading";
import { OrderProofFiles } from "./OrderProofFiles";
import { DesktopOrderDetail, type DesktopOrderDetailSummary } from "./DesktopOrderDetail";
import { DesktopDetailFields, type DesktopDetailField } from "@/shared/ui/details/DesktopDetailFields";
import { Descriptions, Typography } from "antd";
import { useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { ordersApi } from "@/shared/api/orders-api/orders";
import type { Order, OrderCashflow, OrderRebate } from "@/shared/api/types/orders";
import type { OrderEvent } from "@/shared/api/types/order-events";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "@/shared/forms/configurable-field/display";
import { useOrderFormConfig } from "@/shared/forms/configurable-field/context";
import { configurableLabel } from "@/shared/lib/options/optionSets";
import { money } from "@/shared/lib/format";
import { DataTable, ErrorBanner } from "@/shared/ui";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

/** 未关联库存的订单仍可查询自身的业务事实。 */
export function UnboundOrderDetail({ orderId, initialOrder, ledgerRow, desktopSummary }: {
  orderId: number;
  initialOrder?: Order;
  ledgerRow?: Order;
  desktopSummary?: DesktopOrderDetailSummary;
}) {
  const [order, setOrder] = useState<Order | null>(initialOrder ?? null);
  const [error, setError] = useState<NormalizedError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const fields = useOrderFormConfig(order?.order_type);
  const { gameLabel, channelLabel } = useGameReferences();
  const session = useRequestSession(orderId);
  useEffect(() => {
    if (initialOrder?.id === orderId && attempt === 0) {
      setOrder(initialOrder);
      setError(null);
      return;
    }
    const token = session.start();
    setOrder(null);
    setError(null);
    void ordersApi.get(orderId, { fresh: true }).then((value) => {
      if (value.id !== orderId) throw new Error("返回的订单与当前订单不一致");
      if (session.isCurrent(token)) setOrder(value);
    }).catch((cause) => {
      if (session.isCurrent(token)) setError(normalizeError(cause));
    });
    return session.invalidate;
  }, [orderId, attempt, initialOrder, ledgerRow, session]);

  if (error) return <ErrorBanner error={error} onRetry={() => setAttempt((value) => value + 1)} />;
  if (!order || order.id !== orderId) return <DetailLoading message="正在加载订单详情…" />;
  const snapshot = order.account_snapshot;
  const orderValues = order.form_extra;
  const accountValues = snapshot?.extra_values;
  const hasExtras = Boolean(Object.keys(orderValues ?? {}).length || Object.keys(accountValues ?? {}).length);
  const definitions = Object.values(fields.config);
  const extras = fields.ready ? [
    ...buildFormExtraDisplay(orderValues, definitions).map((item) => ({ ...item, source: "order" })),
    ...buildFormExtraDisplay(accountValues, definitions).map((item) => ({ ...item, source: "account" })),
  ].filter((item) => !fields.config[item.key] || fields.config[item.key].is_custom) : [];
  const orderFields: DesktopDetailField[] = [
    { key: "date", label: "业务日期", value: order.trade_date },
    { key: "account", label: "游戏账号/产品", value: snapshot?.game_account || "-" },
    { key: "game", label: "游戏/产品类型", value: snapshot?.game_type_label || (snapshot?.game_type ? gameLabel(snapshot.game_type) : "-") },
    { key: "channel", label: "渠道 / 区服", value: snapshot?.channel_region_label || (snapshot?.channel_region ? channelLabel(snapshot.channel_region) : "-") },
    { key: "phone", label: "绑定手机号", value: snapshot?.bound_phone || "-" },
    { key: "secondary", label: "有无二次", value: snapshot?.has_secondary == null ? "-" : snapshot.has_secondary ? "有" : "无" },
    { key: "description", label: "账号描述", value: snapshot?.account_description || "-", span: "full" },
    { key: "note", label: "订单备注", value: order.note || "-", span: "full" },
  ];
  const extraFields = extras.map((item) => ({
    key: `${item.source}:${item.key}`, label: item.label, value: formatExtraDisplayValue(item.value, fields.config[item.key]?.options),
  }));
  const renderFields = (items: DesktopDetailField[]) => desktopSummary ? <DesktopDetailFields fields={items} /> : (
    <Descriptions size="small" column={2}>
      {items.map(({ key, label, value }) => <Descriptions.Item key={key} label={label} span={key === "description" ? 2 : undefined}>
        {value}
      </Descriptions.Item>)}
    </Descriptions>
  );
  const content = <>
    <Typography.Text type="secondary">该订单未关联库存账号，以下为订单记录。</Typography.Text>
    {renderFields(orderFields)}
    {hasExtras && fields.loading ? <DetailLoading compact message="正在加载字段配置…" /> : null}
    {hasExtras && fields.error ? <ErrorBanner error={{ ...fields.error, message: `字段配置加载失败：${fields.error.message}` }} onRetry={fields.retry} /> : null}
    {extraFields.length ? <>
      <Typography.Text strong>自定义信息</Typography.Text>
      {renderFields(extraFields)}
    </> : null}
    <OrderDetailAllocationSection key={orderId} orderId={orderId} refreshKey={order} />
    <Typography.Text strong>操作明细</Typography.Text>
    <DataTable<OrderEvent> size="small" rowKey="event_no" rows={order.events ?? []} pageSize={10} total={order.events?.length ?? 0} h5Summary={["event_type", "amount", "occurred_on"]} columns={[
      { title: "动作", dataIndex: "event_type", render: (value: string) => configurableLabel("ORDER_EVENT_TYPE", value) },
      { title: "日期", dataIndex: "occurred_on" },
      { title: "金额", dataIndex: "amount", align: "right", render: (value: string) => money(value) },
      { title: "操作人", dataIndex: "operator", render: (value: string | null) => value || "-" },
      { title: "备注", dataIndex: "note", render: (value: string | null) => value || "-" },
    ]} />
    <Typography.Text strong>资金明细</Typography.Text>
    <DataTable<OrderCashflow> size="small" rowKey="flow_no" rows={order.cashflows ?? []} pageSize={10} total={order.cashflows?.length ?? 0} h5Summary={["flow_no", "direction", "amount", "pool_name", "occurred_on"]} columns={[
      { title: "流水号", dataIndex: "flow_no" },
      { title: "资金账户", dataIndex: "pool_name", render: (name: string | null) => name || "-" },
      { title: "日期", dataIndex: "occurred_on" },
      { title: "方向", dataIndex: "direction", render: (value: string) => configurableLabel("FUND_FLOW_DIRECTION", value) },
      { title: "金额", dataIndex: "amount", align: "right", render: (value: string) => money(value) },
      { title: "备注", dataIndex: "note", render: (value: string | null) => value || "-" },
    ]} />
    <Typography.Text strong>返点明细</Typography.Text>
    <DataTable<OrderRebate> size="small" rowKey="rebate_no" rows={order.rebates ?? []} pageSize={10} total={order.rebates?.length ?? 0} h5Summary={["rebate_no", "rebate_type", "amount", "collected_on"]} columns={[
      { title: "返点单号", dataIndex: "rebate_no" },
      { title: "类型", dataIndex: "rebate_type", render: (value: string) => configurableLabel("REBATE_TYPE", value) },
      { title: "收到日期", dataIndex: "collected_on" },
      { title: "金额", dataIndex: "amount", align: "right", render: (value: string) => money(value) },
    ]} />
  </>;
  return desktopSummary ? <DesktopOrderDetail summary={desktopSummary} orderNo={order.order_no}>{content}</DesktopOrderDetail> : (
    <div className="order-detail">
      {order.order_no && <OrderProofFiles key={order.order_no} orderNo={order.order_no} />}
      {content}
    </div>
  );
}
