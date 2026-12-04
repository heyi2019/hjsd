import { OrderDetailDescriptions } from "./OrderDetailDescriptions";
import { Descriptions, Input, Typography } from "antd";
import { useMemo } from "react";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { CashflowDetails } from "../../../finance/cashflow/CashflowDetails";
import type { OrderDetailMeta } from "./OrderDetail.shared";
import type { OrderDraft } from "./editing/editor-types";

/** 订单详情与资金收支弹窗共用同一笔手工收支和返点明细。 */
export function OrderDetailFinanceSection({
  orderId,
  orderExtras,
  editing,
  orderDraft,
  onOrderExtraChange,
  employees = [],
  onCashflowChanged,
  onCashflowBusyChange,
  refreshKey,
}: {
  orderId?: number | null;
  orderExtras: OrderDetailMeta["orderExtras"];
  editing?: boolean;
  orderDraft?: OrderDraft;
  onOrderExtraChange?: (key: string, value: unknown) => void;
  employees?: EmployeeOption[];
  onCashflowChanged?: () => void | Promise<void>;
  onCashflowBusyChange?: (busy: boolean) => void;
  refreshKey?: unknown;
}) {
  const financeFields = useMemo(() => orderExtras.filter((field) => field.section === "FINANCE"), [orderExtras]);
  return <div className="order-detail__section order-detail__section--finance order-finance-list">
    <div className="order-detail__section-heading order-finance-heading"><Typography.Text strong>资金明细</Typography.Text></div>
    <div className="order-detail__meta">
      {financeFields.length ? <div className="order-detail__meta-group">
        <div className="order-detail__meta-group-title">费用与资金补充信息</div>
        <OrderDetailDescriptions columns={4}>
          {financeFields.map((field) => <Descriptions.Item key={field.key} label={field.label}>
            {editing ? <Input aria-label={`编辑${field.label}`} value={String(orderDraft?.form_extra?.[field.key] ?? field.value ?? "")} onChange={(event) => onOrderExtraChange?.(field.key, event.target.value)} /> : field.value}
          </Descriptions.Item>)}
        </OrderDetailDescriptions>
      </div> : null}
      {orderId != null ? <CashflowDetails orderId={orderId} scope="all" users={employees} onChanged={() => onCashflowChanged?.()} onBusyChange={onCashflowBusyChange} refreshKey={refreshKey} showTitle={false} showSummary />
        : <Typography.Text type="secondary">暂无资金明细</Typography.Text>}
    </div>
  </div>;
}
