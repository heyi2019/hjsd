import { OrderDetailDescriptions } from "./OrderDetailDescriptions";
import { Descriptions, Input, Typography } from "antd";
import { useMemo } from "react";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { CashflowDetails } from "../../../finance/cashflow/CashflowDetails";
import { OrderDetailSection, type OrderDetailMeta } from "./OrderDetail.shared";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5DetailFields } from "@h5/shared/ui/H5Detail/H5DetailFields";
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
  const mobile = useH5Viewport();
  return <OrderDetailSection className="order-detail__section--finance order-finance-list" title="资金明细" editing={editing}>
    <div className="order-detail__meta">
      {financeFields.length ? <div className="order-detail__meta-group">
        <div className="order-detail__meta-group-title">费用与资金补充信息</div>
        {mobile && !editing ? <H5DetailFields fields={financeFields} /> : <OrderDetailDescriptions columns={4}>
          {financeFields.map((field) => <Descriptions.Item key={field.key} label={field.label}>
            {editing ? <Input aria-label={`编辑${field.label}`} value={String(orderDraft?.form_extra?.[field.key] ?? field.value ?? "")} onChange={(event) => onOrderExtraChange?.(field.key, event.target.value)} /> : field.value}
          </Descriptions.Item>)}
        </OrderDetailDescriptions>}
      </div> : null}
      {orderId != null ? <CashflowDetails orderId={orderId} scope="all" users={employees} onChanged={() => onCashflowChanged?.()} onBusyChange={onCashflowBusyChange} refreshKey={refreshKey} showTitle={false} h5DetailTable={!editing} />
        : <Typography.Text type="secondary">暂无资金明细</Typography.Text>}
    </div>
  </OrderDetailSection>;
}
