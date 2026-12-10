import { formatOrderCustomers, missingOrderCustomerRole } from "@/business/shared/order_detail/OrderDetail.shared";
import { RightOutlined } from "@ant-design/icons";
import { Pagination, Spin } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { Order } from "@/shared/api/types/orders";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { money } from "@/shared/lib/format";
import { INSTALLMENT_STATUS_LABEL } from "@/shared/lib/labels";
import { columnKey } from "@/shared/lib/listColumns";
import { useOptionSetWithHistory } from "@/shared/lib/optionSets";
import { StatusTag } from "@/shared/ui";
import { ALLOCATION_STATUS_LABEL, getLedgerProfit } from "@/business/orders/helpers";
import "./MobileOrdersList.css";

type Props = {
  rows: Order[];
  columns: ColumnsType<Order>;
  loading: boolean;
  error: boolean;
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number, size: number) => void;
  onOpen: (order: Order) => void;
};

function amount(value: string | null | undefined) {
  return value?.trim() ? `¥${money(value)}` : "—";
}

export function MobileOrdersList({ rows, columns, loading, error, page, pageSize, total, onPageChange, onOpen }: Props) {
  const visible = new Set(columns.map(columnKey));
  const { gameLabel } = useGameReferences();
  const contractStatuses = useOptionSetWithHistory("INSTALLMENT_STATUS");

  function summary(order: Order) {
    const profit = getLedgerProfit(order);
    switch (order.status) {
      case "COMPLETED":
        return <>
          {visible.has("sale_amount") && <span>售出金额 {amount(order.sale_amount)}</span>}
          {visible.has("profit_base") && <span>利润 {amount(profit)}</span>}
        </>;
      case "INSTALLMENT": {
        const status = order.installment_display_status ?? "";
        const label = contractStatuses?.find((option) => option.value === status)?.label;
        return <>
          <span>合约状态 {label ?? INSTALLMENT_STATUS_LABEL[status] ?? (status || "—")}</span>
          <span>分期已收 {amount(order.installment_paid)}</span>
        </>;
      }
      case "ACTIVE":
      case "CANCELLED":
        if (order.status === "ACTIVE" && (order.order_type === "HS" || order.order_type === "TH")) {
          return <>
            {visible.has("inventory_entry_at") && <span>入库日期 {order.inventory_entry_at?.slice(0, 10) || "—"}</span>}
            {visible.has("cost_amount") && <span>成本 {amount(order.cost_amount)}</span>}
          </>;
        }
        if (order.status === "ACTIVE" && order.order_type !== "DG") return null;
        return <>
          <span>业务日期 {order.trade_date || "—"}</span>
          {order.status === "CANCELLED" && order.order_type === "DG" && profit !== null && visible.has("profit_base") && <span>利润 {amount(profit)}</span>}
          {visible.has("inventory_operator") && <span>业务负责人 {order.business_operator || "—"}</span>}
        </>;
      default:
        return null;
    }
  }

  return <>
    <section className="orders-mobile-list" aria-label="订单列表" aria-busy={loading}>
      {!error && rows.map((order) => {
        const game = order.account_game_type_label || (order.account_game_type && gameLabel(order.account_game_type));
        const identity = [
          visible.has("account_game_type") && game,
          visible.has("account_game_account") && order.account_game_account,
        ].filter(Boolean).join(" · ");
        return <button className="orders-mobile-row" key={order.id} type="button" disabled={loading} onClick={() => onOpen(order)}>
          <span className="orders-mobile-row__identity">{identity || "订单详情"}</span>
          {visible.has("status") && <span className="orders-mobile-row__status"><StatusTag status={order.status} optionSet="ORDER_STATUS" /></span>}
          <span className="orders-mobile-row__fields">
            {visible.has("order_no") && <span>{order.order_no}</span>}
            {visible.has("customers") && order.customers?.length ? <span className="orders-mobile-row__customers">{formatOrderCustomers(order.customers)}</span> : null}
            {visible.has("customers") && missingOrderCustomerRole(order) && <span>客户待关联</span>}
            {visible.has("customers") && order.order_type === "TH" && (order.supplier_linked === false ? <span>供货方待关联</span> : order.supplier_name ? <span>{order.supplier_name}</span> : null)}
            {summary(order)}
            {visible.has("allocation_status") && <span>分润状态 {order.allocation_status ? <StatusTag status={order.allocation_status} label={ALLOCATION_STATUS_LABEL[order.allocation_status]} color={order.allocation_status === "allocated" ? "green" : "red"} /> : "—"}</span>}
          </span>
          <RightOutlined className="orders-mobile-row__arrow" aria-hidden />
        </button>;
      })}
      {loading && <div className="orders-mobile-list__notice" role="status"><Spin size="small" /> 正在加载订单…</div>}
      {!loading && (error || !rows.length) && <div className="orders-mobile-list__notice">
        {error ? "订单数据不可用，请点击重新加载" : "暂无业务订单"}
      </div>}
    </section>
    {!error && total > 0 && <Pagination size="small" className="orders-mobile-list__paging" current={page}
      pageSize={pageSize} total={total} showSizeChanger showLessItems disabled={loading} onChange={onPageChange} />}
  </>;
}
