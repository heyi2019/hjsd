import { DataState } from "@/shared/ui/DataState";
import type { ReactNode } from "react";
import type { ColumnsType } from "antd/es/table";
import type { Order } from "@/shared/api/types/orders";
import { customIcon } from "@/shared/ui/game_icon/GameIcon";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { useOptionSetWithHistory } from "@/shared/lib/options/optionSets";
import { INSTALLMENT_STATUS_LABEL } from "@/shared/lib/labels";
import { StatusTag } from "@/shared/ui";
import { ALLOCATION_STATUS_LABEL } from "@/business/orders/helpers";
import { H5CardList, type H5CardListProps } from "@h5/shared/ui/H5CardList";
import { visibleFieldKeys } from "@h5/shared/ui/H5TableRecord";
import { H5AccountCard } from "@h5/business/shared/H5AccountCard";
import { OrderPartyLinks } from "@/business/shared/order_detail/OrderPartyLinks";
import { H5OrderSummary } from "./H5OrderSummary";
import "./H5OrdersList.css";

type Props = H5CardListProps<Order> & {
  columns: ColumnsType<Order>;
  error: boolean;
  pendingAllocation?: boolean;
  allocationComplete?: boolean;
  emptyText?: ReactNode;
  onOpen: (order: Order) => void;
  onAllocation?: (order: Order) => void;
};

export function H5OrdersList({ columns, error, pendingAllocation, allocationComplete, onOpen, onAllocation, emptyText = "暂无业务订单", ...list }: Props) {
  const visible = visibleFieldKeys(columns);
  const { gameLabel, data: games } = useGameReferences();
  const contractStatuses = useOptionSetWithHistory("INSTALLMENT_STATUS");

  const stale = error && list.rows.length > 0;
  const cards = <H5CardList {...list} className="orders-h5-list" label="订单列表"
    errorText={error && !stale ? "订单数据不可用" : undefined}
    emptyText={pendingAllocation && allocationComplete ? "当前筛选下已全部分润" : emptyText}>
    {order => {
      const game = visible.has("account_game_type") && (order.account_game_type_label || (order.account_game_type && gameLabel(order.account_game_type)));
      const account = visible.has("account_game_account") && order.account_game_account;
      const parties = visible.has("customers") && Boolean(order.customers?.length || order.counterparties?.length);
      const allocation = visible.has("allocation_status") && order.allocation_status;
      // 回库或取消后仍可能保留上一次售卖记录。
      const saleDate = visible.has("sale_at") && (order.status === "COMPLETED" || order.status === "INSTALLMENT")
        ? order.sale_at?.slice(0, 10) : null;
      const contractStatus = order.status === "INSTALLMENT" && order.installment_display_status;
      const showContractStatus = contractStatus && !["ACTIVE", "SETTLED", "CLOSED"].includes(contractStatus);
      const contractLabel = showContractStatus
        ? contractStatuses?.find((option) => option.value === contractStatus)?.label ?? INSTALLMENT_STATUS_LABEL[contractStatus] ?? contractStatus
        : undefined;
      const footer = parties ? <div className="orders-h5-row__customers">
        <OrderPartyLinks customers={order.customers} counterparties={order.counterparties} mobile />
      </div> : null;
      const status = visible.has("status") && <StatusTag status={order.status} optionSet="ORDER_STATUS" />;
      const allocationTag = allocation && <StatusTag status={allocation} label={ALLOCATION_STATUS_LABEL[allocation]}
        color={allocation === "allocated" ? "green" : "orange"} />;
      const openAllocation = allocation && order.profit_allocation_allowed && onAllocation;
      const secondaryStatus = (contractLabel || allocation) && <span className="orders-h5-row__secondary-status">
        {saleDate && status}
        {contractStatus && contractLabel && <span aria-label={`合约状态：${contractLabel}`}>
          <StatusTag status={contractStatus} label={contractLabel} />
        </span>}
        {allocation && (openAllocation
          ? <button type="button" className="orders-h5-row__allocation" disabled={list.loading || stale}
              aria-label={`${ALLOCATION_STATUS_LABEL[allocation]}，打开分润`} onClick={() => openAllocation(order)}>
              {allocationTag}
            </button>
          : <span aria-label={`分润状态：${ALLOCATION_STATUS_LABEL[allocation]}`}>{allocationTag}</span>)}
      </span>;
      // 分期、分润等额外状态沿用多行摘要，避免占用金额位置。
      const purchase = order.status === "ACTIVE" && (order.order_type === "HS" || order.order_type === "TH");
      const compact = !secondaryStatus && (purchase || order.status === "COMPLETED");
      const entryDate = purchase && visible.has("inventory_entry_at") ? order.inventory_entry_at?.slice(0, 10) : null;
      const amounts = <H5OrderSummary order={order} visible={visible} compact={compact} />;
      const showAmounts = visible.has("cost_amount") || (!purchase && visible.has("profit_base"));
      return <H5AccountCard key={order.id} className="orders-h5-row" game={game} icon={customIcon(games, order.account_game_type || game || undefined)} account={account}
        linkedLabel={openAllocation ? [game, account, visible.has("order_no") && order.order_no, "订单详情"].filter(Boolean).join(" ") : undefined}
        fallback="订单详情" loading={list.loading} unbound={order.account_id == null} onOpen={() => onOpen(order)} footer={footer}
        status={saleDate && secondaryStatus ? null : status}
        secondaryStatus={compact ? (showAmounts && <span className="orders-h5-row__amounts">{amounts}</span>) : saleDate ? <>
          {secondaryStatus}
          <time className="orders-h5-row__sale-date" dateTime={saleDate} aria-label={`售出日期：${saleDate}`}>{saleDate}</time>
        </> : secondaryStatus}>
        <span className="h5-card-meta">
          {visible.has("order_no") && <span className="h5-card-number">{order.order_no}</span>}
          {compact ? <>
            {entryDate && <span>入库 {entryDate}</span>}
            {saleDate && <span>出库 <time dateTime={saleDate}>{saleDate}</time></span>}
          </> : amounts}
          {visible.has("customers") && order.order_type === "TH" && (order.supplier_linked === false ? <span>供货方待关联</span> : !order.counterparties?.length && order.supplier_name ? <span>{order.supplier_name}</span> : null)}
        </span>
      </H5AccountCard>;
    }}
  </H5CardList>;
  return <>
    {stale ? <DataState className="orders-h5-list-notice" loading={list.loading} loadingContent="正在刷新订单…"
      errorText="刷新失败，当前显示上次结果" onRetry={list.onReload} emptyText={null} />
      : pendingAllocation && !error && list.total > 0 && <div className="orders-h5-list-notice" role="status">
        {list.loading ? "正在刷新订单…" : `剩余未分润 ${list.total} 笔`}
      </div>}
    {cards}
  </>;
}
