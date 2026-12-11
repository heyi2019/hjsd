import { missingOrderCustomerRole } from "@/business/shared/order_detail/OrderDetail.shared";
import { RightOutlined } from "@ant-design/icons";
import { Pagination } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { Order } from "@/shared/api/types/orders";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { money } from "@/shared/lib/format";
import { INSTALLMENT_STATUS_LABEL } from "@/shared/lib/labels";
import { columnKey } from "@/shared/lib/listColumns";
import { useOptionSetWithHistory } from "@/shared/lib/optionSets";
import { StatusTag } from "@/shared/ui";
import { ALLOCATION_STATUS_LABEL, getLedgerProfit } from "@/business/orders/helpers";
import { H5PullToRefresh } from "@h5/shared/ui/H5PullToRefresh";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { OrderPartyLinks } from "@/business/shared/order_detail/OrderPartyLinks";
import "./H5OrdersList.css";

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
  onReload?: () => void | Promise<unknown>;
};

function amount(value: string | null | undefined) {
  return value?.trim() ? `¥${money(value)}` : "—";
}

export function H5OrdersList({ rows, columns, loading, error, page, pageSize, total, onPageChange, onOpen, onReload }: Props) {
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
          <span aria-label={`合约状态：${label ?? INSTALLMENT_STATUS_LABEL[status] ?? (status || "—")}`}>{label ?? INSTALLMENT_STATUS_LABEL[status] ?? (status || "—")}</span>
          {visible.has("sale_amount") && <span>售出金额 {amount(order.sale_amount)}</span>}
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
    <H5PullToRefresh onRefresh={onReload ?? (() => undefined)} disabled={loading || !onReload}>
      <section className="orders-h5-list" aria-label="订单列表" aria-busy={loading}>
        {!error && rows.map((order) => {
          const game = order.account_game_type_label || (order.account_game_type && gameLabel(order.account_game_type));
          const identity = [
            visible.has("account_game_type") && game,
            visible.has("account_game_account") && order.account_game_account,
          ].filter(Boolean).join(" · ");
          return <div className="orders-h5-row" key={order.id}>
            <button className="orders-h5-row__main" type="button" disabled={loading} onClick={() => onOpen(order)}>
            <span className="orders-h5-row__identity">{identity || "订单详情"}</span>
            {visible.has("status") && <span className="orders-h5-row__status"><StatusTag status={order.status} optionSet="ORDER_STATUS" /></span>}
            <span className="orders-h5-row__fields">
              <span className="orders-h5-row__group">
                {visible.has("order_no") && <span>{order.order_no}</span>}
                {visible.has("customers") && missingOrderCustomerRole(order) && <span>客户待关联</span>}
                {visible.has("customers") && order.order_type === "TH" && (order.supplier_linked === false ? <span>供货方待关联</span> : !order.counterparties?.length && order.supplier_name ? <span>{order.supplier_name}</span> : null)}
              </span>
              <span className="orders-h5-row__group">
                {summary(order)}
                {visible.has("allocation_status") && order.allocation_status && <span className="orders-h5-row__allocation" aria-label={`分润状态：${ALLOCATION_STATUS_LABEL[order.allocation_status]}`}><StatusTag status={order.allocation_status} label={ALLOCATION_STATUS_LABEL[order.allocation_status]} color={order.allocation_status === "allocated" ? "green" : "red"} /></span>}
              </span>
            </span>
            <RightOutlined className="orders-h5-row__arrow" aria-hidden />
            </button>
            {visible.has("customers") && (order.customers?.length || order.counterparties?.length) ? <span className="orders-h5-row__customers"><OrderPartyLinks customers={order.customers} counterparties={order.counterparties} mobile /></span> : null}
          </div>;
        })}
        {loading && <H5ListSkeleton rows={Math.min(pageSize, 5)} />}
        {!loading && error && <div className="orders-h5-list__notice">
          订单数据不可用
          {onReload && <button type="button" className="h5-list-retry" onClick={() => onReload()}>重新加载</button>}
        </div>}
        {!loading && !error && !rows.length && <div className="orders-h5-list__notice">暂无业务订单</div>}
      </section>
    </H5PullToRefresh>
    {!error && total > 0 && <Pagination size="small" className="orders-h5-list__paging" current={page}
      pageSize={pageSize} total={total} showSizeChanger showLessItems disabled={loading} onChange={onPageChange} />}
  </>;
}
