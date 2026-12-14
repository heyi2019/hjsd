import { OrderProofFiles } from "../shared/order_detail/OrderProofFiles";
import { Descriptions, Spin, Typography } from "antd";
import { useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { ordersApi } from "../../shared/api/orders-api/orders";
import type { Order, OrderCashflow, OrderRebate } from "../../shared/api/types/orders";
import type { OrderEvent } from "../../shared/api/types/order-events";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "../../shared/forms/configurable-field/display";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { configurableLabel } from "../../shared/lib/optionSets";
import { money } from "../../shared/lib/format";
import { DataTable, ErrorBanner } from "../../shared/ui";
import { useGameReferences } from "../../shared/hooks/useGameReferences";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";

/** 未关联库存的订单仍可查询自身的业务事实。 */
export function UnboundOrderDetail({ orderId, initialOrder, ledgerRow }: {
  orderId: number;
  initialOrder?: Order;
  ledgerRow?: Order;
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
  if (!order || order.id !== orderId) return <Spin size="small" />;
  const snapshot = order.account_snapshot;
  const orderValues = order.form_extra;
  const accountValues = snapshot?.extra_values;
  const hasExtras = Boolean(Object.keys(orderValues ?? {}).length || Object.keys(accountValues ?? {}).length);
  const definitions = Object.values(fields.config);
  const extras = fields.ready ? [
    ...buildFormExtraDisplay(orderValues, definitions).map((item) => ({ ...item, source: "order" })),
    ...buildFormExtraDisplay(accountValues, definitions).map((item) => ({ ...item, source: "account" })),
  ].filter((item) => !fields.config[item.key] || fields.config[item.key].is_custom) : [];
  return <div className="order-detail">
      {order.order_no && <OrderProofFiles key={order.order_no} orderNo={order.order_no} />}
    <Typography.Text type="secondary">该订单未关联库存账号，以下为订单记录。</Typography.Text>
    <Descriptions size="small" column={2}>
      <Descriptions.Item label="业务日期">{order.trade_date}</Descriptions.Item>
      <Descriptions.Item label="游戏账号/产品">{snapshot?.game_account || "-"}</Descriptions.Item>
      <Descriptions.Item label="游戏/产品类型">{snapshot?.game_type_label || (snapshot?.game_type ? gameLabel(snapshot.game_type) : "-")}</Descriptions.Item>
      <Descriptions.Item label="渠道 / 区服">{snapshot?.channel_region_label || (snapshot?.channel_region ? channelLabel(snapshot.channel_region) : "-")}</Descriptions.Item>
      <Descriptions.Item label="绑定手机号">{snapshot?.bound_phone || "-"}</Descriptions.Item>
      <Descriptions.Item label="有无二次">{snapshot?.has_secondary == null ? "-" : snapshot.has_secondary ? "有" : "无"}</Descriptions.Item>
      <Descriptions.Item label="账号描述" span={2}>{snapshot?.account_description || "-"}</Descriptions.Item>
      <Descriptions.Item label="订单备注">{order.note || "-"}</Descriptions.Item>
    </Descriptions>
    {hasExtras && fields.loading ? <div role="status">正在加载字段配置…</div> : null}
    {hasExtras && fields.error ? <ErrorBanner error={{ ...fields.error, message: `字段配置加载失败：${fields.error.message}` }} onRetry={fields.retry} /> : null}
    {extras.length ? <>
      <Typography.Text strong>自定义信息</Typography.Text>
      <Descriptions size="small" column={2}>
        {extras.map((item) => <Descriptions.Item key={`${item.source}:${item.key}`} label={item.label}>
          {formatExtraDisplayValue(item.value, fields.config[item.key]?.options)}
        </Descriptions.Item>)}
      </Descriptions>
    </> : null}
    <Typography.Text strong>操作明细</Typography.Text>
    <DataTable<OrderEvent> size="small" rowKey="event_no" rows={order.events ?? []} page={1} pageSize={10} total={order.events?.length ?? 0} onPageChange={() => undefined} h5Summary={["event_type", "amount", "occurred_on"]} columns={[
      { title: "动作", dataIndex: "event_type", render: (value: string) => configurableLabel("ORDER_EVENT_TYPE", value) },
      { title: "日期", dataIndex: "occurred_on" },
      { title: "金额", dataIndex: "amount", align: "right", render: (value: string) => money(value) },
      { title: "操作人", dataIndex: "operator", render: (value: string | null) => value || "-" },
      { title: "备注", dataIndex: "note", render: (value: string | null) => value || "-" },
    ]} />
    <Typography.Text strong>资金明细</Typography.Text>
    <DataTable<OrderCashflow> size="small" rowKey="flow_no" rows={order.cashflows ?? []} page={1} pageSize={10} total={order.cashflows?.length ?? 0} onPageChange={() => undefined} h5Summary={["flow_no", "direction", "amount", "occurred_on"]} columns={[
      { title: "流水号", dataIndex: "flow_no" },
      { title: "日期", dataIndex: "occurred_on" },
      { title: "方向", dataIndex: "direction", render: (value: string) => configurableLabel("FUND_FLOW_DIRECTION", value) },
      { title: "金额", dataIndex: "amount", align: "right", render: (value: string) => money(value) },
      { title: "备注", dataIndex: "note", render: (value: string | null) => value || "-" },
    ]} />
    <Typography.Text strong>返点明细</Typography.Text>
    <DataTable<OrderRebate> size="small" rowKey="rebate_no" rows={order.rebates ?? []} page={1} pageSize={10} total={order.rebates?.length ?? 0} onPageChange={() => undefined} h5Summary={["rebate_no", "rebate_type", "amount", "collected_on"]} columns={[
      { title: "返点单号", dataIndex: "rebate_no" },
      { title: "类型", dataIndex: "rebate_type", render: (value: string) => configurableLabel("REBATE_TYPE", value) },
      { title: "收到日期", dataIndex: "collected_on" },
      { title: "金额", dataIndex: "amount", align: "right", render: (value: string) => money(value) },
    ]} />
  </div>;
}
