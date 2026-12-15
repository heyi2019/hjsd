import type { ColumnsType } from "antd/es/table";
import type { Order } from "@/shared/api/types/orders";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { useOptionSetWithHistory } from "@/shared/lib/optionSets";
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
  onOpen: (order: Order) => void;
};

export function H5OrdersList({ columns, error, onOpen, ...list }: Props) {
  const visible = visibleFieldKeys(columns);
  const { gameLabel } = useGameReferences();
  const contractStatuses = useOptionSetWithHistory("INSTALLMENT_STATUS");

  return <H5CardList {...list} className="orders-h5-list" label="订单列表"
    errorText={error ? "订单数据不可用" : undefined} emptyText="暂无业务订单">
    {order => {
      const game = visible.has("account_game_type") && (order.account_game_type_label || (order.account_game_type && gameLabel(order.account_game_type)));
      const account = visible.has("account_game_account") && order.account_game_account;
      const parties = visible.has("customers") && Boolean(order.customers?.length || order.counterparties?.length);
      const allocation = visible.has("allocation_status") && order.allocation_status;
      const contractStatus = order.status === "INSTALLMENT" && order.installment_display_status;
      const showContractStatus = contractStatus && !["ACTIVE", "SETTLED", "CLOSED"].includes(contractStatus);
      const contractLabel = showContractStatus
        ? contractStatuses?.find((option) => option.value === contractStatus)?.label ?? INSTALLMENT_STATUS_LABEL[contractStatus] ?? contractStatus
        : undefined;
      const footer = parties ? <div className="orders-h5-row__footer orders-h5-row__customers">
        <OrderPartyLinks customers={order.customers} counterparties={order.counterparties} mobile />
      </div> : null;
      return <H5AccountCard key={order.id} className="orders-h5-row" game={game} account={account}
        fallback="订单详情" loading={list.loading} onOpen={() => onOpen(order)} footer={footer}>
        {visible.has("status") && <span className="orders-h5-row__status"><StatusTag status={order.status} optionSet="ORDER_STATUS" /></span>}
        <span className="orders-h5-row__fields">
          <span className="orders-h5-row__group">
            {visible.has("order_no") && <span className="orders-h5-row__number">{order.order_no}</span>}
            <H5OrderSummary order={order} visible={visible} />
            {visible.has("customers") && order.order_type === "TH" && (order.supplier_linked === false ? <span>供货方待关联</span> : !order.counterparties?.length && order.supplier_name ? <span>{order.supplier_name}</span> : null)}
          </span>
        </span>
        {(contractLabel || allocation) && <span className="orders-h5-row__secondary-status">
          {contractStatus && contractLabel && <span aria-label={`合约状态：${contractLabel}`}>
            <StatusTag status={contractStatus} label={contractLabel} />
          </span>}
          {allocation && <span aria-label={`分润状态：${ALLOCATION_STATUS_LABEL[allocation]}`}>
            <StatusTag status={allocation} label={ALLOCATION_STATUS_LABEL[allocation]} color={allocation === "allocated" ? "green" : "red"} />
          </span>}
        </span>}
      </H5AccountCard>;
    }}
  </H5CardList>;
}
