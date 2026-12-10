import { formatOrderCustomers } from "@/business/shared/order_detail/OrderDetail.shared";
import { RightOutlined, SearchOutlined } from "@ant-design/icons";
import { Card, Input, Pagination, Select } from "antd";
import type { ReactNode } from "react";
import { useMatch } from "react-router-dom";
import { INVENTORY_DETAIL_PATH } from "@/business/businessCenter";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { columnKey } from "@/shared/lib/listColumns";
import { ErrorBanner, MoneyText } from "@/shared/ui";
import { useH5ListNavigation } from "@h5/shared/ui/useH5ListNavigation";
import { H5PullToRefresh } from "@h5/shared/ui/H5PullToRefresh";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { H5InventoryDetail, type H5InventoryDetailList, type H5InventoryDetailState } from "./H5InventoryDetail";
import { inventoryRowKey, type InventoryOrderRow } from "@/business/inventory/InventoryPanel/types";
import type { InventoryController } from "@/business/inventory/InventoryPanel/useInventoryController";
import "./H5InventoryLedger.css";

export function H5InventoryLedger({ list, detail, toolbar, stats, emptyText, createAction, renderDetail, onLeaveDetail }: {
  list: H5InventoryDetailList & Pick<InventoryController["list"], "page" | "pageSize" | "totalCount" | "setPage" | "setPageSize" | "keyword" | "setKeyword" | "gameTypeFilter" | "setGameTypeFilter" | "gameTypeOptions">;
  detail: H5InventoryDetailState;
  toolbar: ReactNode;
  stats: ReactNode;
  emptyText: ReactNode;
  createAction?: ReactNode;
  renderDetail: (row: InventoryOrderRow) => ReactNode;
  onLeaveDetail: (row: InventoryOrderRow) => void;
}) {
  const match = useMatch(INVENTORY_DETAIL_PATH);
  const open = useH5ListNavigation(match?.pathname);
  const { gameLabel } = useGameReferences();
  const visible = new Set(list.displayColumns.map(columnKey));
  const { page, pageSize, rows, totalCount, listLoading } = list;

  if (match) return (
    <H5InventoryDetail key={match.pathname} orderId={Number(match.params.orderId)} accountId={Number(match.params.accountId)}
      list={list} detail={detail} renderDetail={renderDetail} onLeave={onLeaveDetail} />
  );
  return (
    <Card className="glass ui-list-card--h5 inventory-h5-ledger" title="库存中心" extra={createAction}>
      <ErrorBanner error={list.error} onRetry={() => void list.load()} />
      {toolbar}
      {stats}
      <div className="inventory-h5-ledger__searchbar">
        <Input allowClear prefix={<SearchOutlined aria-hidden />} value={list.keyword}
          placeholder="搜索库存编号 / 账号 / 订单号" aria-label="搜索库存"
          onChange={(event) => { list.setKeyword(event.target.value); list.setPage(1); }} />
      </div>
      <div className="inventory-h5-ledger__filterbar">
        <Select allowClear placeholder="全部游戏类型" aria-label="游戏类型筛选"
          value={list.gameTypeFilter} options={list.gameTypeOptions}
          onChange={(value) => { list.setGameTypeFilter(value); list.setPage(1); }} />
      </div>
      <H5PullToRefresh onRefresh={() => void list.load()} disabled={listLoading}>
        <div className="inventory-h5-list" aria-busy={listLoading} aria-label="库存列表">
          {rows.map((row) => {
            const game = visible.has("account_game_type") && row.account_game_type ? gameLabel(row.account_game_type) : "";
            const account = visible.has("account_game_account") && row.account_game_account;
            const age = visible.has("inventory_age") ? row.account.inventory_age_days : null;
            const identifiers = [
              visible.has("stock_no") && row.stock_no && `库存 ${row.stock_no}`,
              visible.has("order_no") && row.order_no && `订单 ${row.order_no}`,
            ].filter(Boolean).join(" · ");
            return <button key={inventoryRowKey(row.id, row.account.id)} className="inventory-h5-row"
              type="button" onClick={() => open(`/business/inventory/${row.id}/${row.account.id}`)} disabled={listLoading}>
              <span className="inventory-h5-row__identity">{[game, account].filter(Boolean).join(" · ") || "库存详情"}</span>
              <span className="inventory-h5-row__age">{age != null && `在手 ${age} 天`}</span>
              <span className="inventory-h5-row__ids">{identifiers}</span>
              {visible.has("customers") && row.customers?.length ? <span className="inventory-h5-row__customer">{formatOrderCustomers(row.customers)}</span> : null}
              {visible.has("cost_amount") && <span className="inventory-h5-row__cost">成本 <MoneyText value={row.cost_amount} /></span>}
              <RightOutlined className="inventory-h5-row__arrow" aria-hidden />
            </button>;
          })}
          {listLoading && <H5ListSkeleton rows={Math.min(pageSize, 5)} />}
          {!rows.length && !listLoading && <div className="inventory-h5-list__notice">{emptyText}</div>}
        </div>
      </H5PullToRefresh>
      {!!totalCount && <Pagination size="small" className="inventory-h5-list__paging" current={page} pageSize={pageSize}
        total={totalCount} showSizeChanger showLessItems onChange={(next, size) => { list.setPage(next); list.setPageSize(size); }} />}
    </Card>
  );
}
