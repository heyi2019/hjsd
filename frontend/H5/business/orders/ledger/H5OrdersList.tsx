import { RightOutlined } from "@ant-design/icons";
import { Pagination } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { Order } from "@/shared/api/types/orders";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { columnKey } from "@/shared/lib/listColumns";
import { useOptionSetWithHistory } from "@/shared/lib/optionSets";
import { StatusTag } from "@/shared/ui";
import { ALLOCATION_STATUS_LABEL } from "@/business/orders/helpers";
import { H5PullToRefresh, H5RetryButton } from "@h5/shared/ui/H5PullToRefresh";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { OrderPartyLinks } from "@/business/shared/order_detail/OrderPartyLinks";
import { H5OrderSummary } from "./H5OrderSummary";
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

export function H5OrdersList({ rows, columns, loading, error, page, pageSize, total, onPageChange, onOpen, onReload }: Props) {
  const visible = new Set(columns.map(columnKey));
  const { gameLabel } = useGameReferences();
  const contractStatuses = useOptionSetWithHistory("INSTALLMENT_STATUS");

  return <>
    <H5PullToRefresh onRefresh={onReload} disabled={loading}>
      <section className="orders-h5-list" aria-label="订单列表" aria-busy={loading}>
        {!error && rows.map((order) => {
          const game = visible.has("account_game_type") && (order.account_game_type_label || (order.account_game_type && gameLabel(order.account_game_type)));
          const account = visible.has("account_game_account") && order.account_game_account;
          return <div className="orders-h5-row" key={order.id}>
            <button className="orders-h5-row__main" type="button" disabled={loading} onClick={() => onOpen(order)}>
            <span className="orders-h5-row__identity">
              {game && account ? <>{game}<span className="orders-h5-row__account"> · {account}</span></> : game || account || "订单详情"}
            </span>
            {visible.has("status") && <span className="orders-h5-row__status"><StatusTag status={order.status} optionSet="ORDER_STATUS" /></span>}
            <span className="orders-h5-row__fields">
              <span className="orders-h5-row__group">
                {visible.has("order_no") && <span className="orders-h5-row__number">{order.order_no}</span>}
                <H5OrderSummary order={order} visible={visible} statusLabel={contractStatuses?.find((option) => option.value === order.installment_display_status)?.label} />
                {visible.has("customers") && order.order_type === "TH" && (order.supplier_linked === false ? <span>供货方待关联</span> : !order.counterparties?.length && order.supplier_name ? <span>{order.supplier_name}</span> : null)}
              </span>
            </span>
            <RightOutlined className="orders-h5-row__arrow" aria-hidden />
            </button>
            {(visible.has("customers") && Boolean(order.customers?.length || order.counterparties?.length) || visible.has("allocation_status") && order.allocation_status) ? <div className="orders-h5-row__footer">
              <span className="orders-h5-row__customers">{visible.has("customers") && <OrderPartyLinks customers={order.customers} counterparties={order.counterparties} mobile />}</span>
              {visible.has("allocation_status") && order.allocation_status && <span className="orders-h5-row__allocation" aria-label={`分润状态：${ALLOCATION_STATUS_LABEL[order.allocation_status]}`}><StatusTag status={order.allocation_status} label={ALLOCATION_STATUS_LABEL[order.allocation_status]} color={order.allocation_status === "allocated" ? "green" : "red"} /></span>}
            </div> : null}
          </div>;
        })}
        {loading && <H5ListSkeleton rows={Math.min(pageSize, 5)} />}
        {!loading && error && <div className="orders-h5-list__notice">
          订单数据不可用
          <H5RetryButton onReload={onReload} />
        </div>}
        {!loading && !error && !rows.length && <div className="orders-h5-list__notice">暂无业务订单</div>}
      </section>
    </H5PullToRefresh>
    {!error && total > 0 && <Pagination size="small" className="orders-h5-list__paging" current={page}
      pageSize={pageSize} total={total} showSizeChanger showLessItems disabled={loading} onChange={onPageChange} />}
  </>;
}
