import { formatOrderCustomers } from "@/business/shared/order_detail/OrderDetail.shared";
import { RightOutlined } from "@ant-design/icons";
import { Card, Pagination, Spin } from "antd";
import type { ReactNode } from "react";
import { useMatch } from "react-router-dom";
import { INVENTORY_DETAIL_PATH } from "@/business/businessCenter";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { columnKey } from "@/shared/lib/listColumns";
import { ErrorBanner, MoneyText } from "@/shared/ui";
import { useMobileListNavigation } from "@h5/shared/ui/useMobileListNavigation";
import { MobileInventoryDetail, type MobileInventoryDetailList, type MobileInventoryDetailState } from "./MobileInventoryDetail";
import { inventoryRowKey, type InventoryOrderRow } from "@/business/inventory/InventoryPanel/types";
import type { InventoryController } from "@/business/inventory/InventoryPanel/useInventoryController";
import "./MobileInventoryLedger.css";

export function MobileInventoryLedger({ list, detail, toolbar, stats, emptyText, createAction, renderDetail, onLeaveDetail }: {
  list: MobileInventoryDetailList & Pick<InventoryController["list"], "page" | "pageSize" | "totalCount" | "setPage" | "setPageSize">;
  detail: MobileInventoryDetailState;
  toolbar: ReactNode;
  stats: ReactNode;
  emptyText: ReactNode;
  createAction?: ReactNode;
  renderDetail: (row: InventoryOrderRow) => ReactNode;
  onLeaveDetail: (row: InventoryOrderRow) => void;
}) {
  const match = useMatch(INVENTORY_DETAIL_PATH);
  const open = useMobileListNavigation(match?.pathname);
  const { gameLabel } = useGameReferences();
  const visible = new Set(list.displayColumns.map(columnKey));
  const { page, pageSize, rows, totalCount, listLoading } = list;

  if (match) return (
    <MobileInventoryDetail key={match.pathname} orderId={Number(match.params.orderId)} accountId={Number(match.params.accountId)}
      list={list} detail={detail} renderDetail={renderDetail} onLeave={onLeaveDetail} />
  );
  return (
    <Card className="glass ui-list-card--mobile inventory-mobile-ledger" title="库存中心" extra={createAction}>
      <ErrorBanner error={list.error} onRetry={() => void list.load()} />
      {toolbar}
      {stats}
      <div className="inventory-mobile-list" aria-busy={listLoading} aria-label="库存列表">
        {rows.map((row) => {
          const game = visible.has("account_game_type") && row.account_game_type ? gameLabel(row.account_game_type) : "";
          const account = visible.has("account_game_account") && row.account_game_account;
          const age = visible.has("inventory_age") ? row.account.inventory_age_days : null;
          const identifiers = [
            visible.has("stock_no") && row.stock_no && `库存 ${row.stock_no}`,
            visible.has("order_no") && row.order_no && `订单 ${row.order_no}`,
          ].filter(Boolean).join(" · ");
          return <button key={inventoryRowKey(row.id, row.account.id)} className="inventory-mobile-row"
            type="button" onClick={() => open(`/business/inventory/${row.id}/${row.account.id}`)} disabled={listLoading}>
            <span className="inventory-mobile-row__identity">{[game, account].filter(Boolean).join(" · ") || "库存详情"}</span>
            <span className="inventory-mobile-row__age">{age != null && `在手 ${age} 天`}</span>
            <span className="inventory-mobile-row__ids">{identifiers}</span>
            {visible.has("customers") && row.customers?.length ? <span className="inventory-mobile-row__customer">{formatOrderCustomers(row.customers)}</span> : null}
            {visible.has("cost_amount") && <span className="inventory-mobile-row__cost">成本 <MoneyText value={row.cost_amount} /></span>}
            <RightOutlined className="inventory-mobile-row__arrow" aria-hidden />
          </button>;
        })}
        {listLoading && <div className="inventory-mobile-list__notice" role="status"><Spin size="small" /> 正在加载库存…</div>}
        {!rows.length && !listLoading && <div className="inventory-mobile-list__notice">{emptyText}</div>}
      </div>
      {!!totalCount && <Pagination size="small" className="inventory-mobile-list__paging" current={page} pageSize={pageSize}
        total={totalCount} showSizeChanger showLessItems onChange={(next, size) => { list.setPage(next); list.setPageSize(size); }} />}
    </Card>
  );
}
