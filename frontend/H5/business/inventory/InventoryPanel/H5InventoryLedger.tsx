import { Card, Pagination } from "antd";
import type { ReactNode } from "react";
import { useMatch } from "react-router-dom";
import { INVENTORY_DETAIL_PATH } from "@/business/businessCenter";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { columnKey } from "@/shared/lib/listColumns";
import { parseInventoryAgeLevels } from "@/shared/lib/inventoryAgeLevels";
import { useOptionSet } from "@/shared/lib/optionSets";
import { ErrorBanner } from "@/shared/ui";
import { useH5ListNavigation } from "@h5/shared/ui/useH5ListNavigation";
import { H5PullToRefresh } from "@h5/shared/ui/H5PullToRefresh";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { H5InventoryListRow } from "./H5InventoryListRow";
import { H5InventoryDetail, type H5InventoryDetailList, type H5InventoryDetailState } from "./H5InventoryDetail";
import { inventoryRowKey, type InventoryOrderRow } from "@/business/inventory/InventoryPanel/types";
import type { InventoryController } from "@/business/inventory/InventoryPanel/useInventoryController";
import "./H5InventoryLedger.css";

export function H5InventoryLedger({ list, detail, toolbar, stats, emptyText, createAction, renderDetail, onLeaveDetail }: {
  list: H5InventoryDetailList & Pick<InventoryController["list"], "page" | "pageSize" | "totalCount" | "setPage" | "setPageSize">;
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
  const ageLevels = parseInventoryAgeLevels(useOptionSet("BUSINESS_OVERVIEW_REMINDERS"));
  const visible = new Set(list.displayColumns.map(columnKey));
  const { page, pageSize, rows, totalCount, listLoading } = list;

  if (match) return (
    <H5InventoryDetail key={match.pathname} orderId={Number(match.params.orderId)} accountId={Number(match.params.accountId)}
      list={list} detail={detail} renderDetail={renderDetail} onLeave={onLeaveDetail} />
  );
  return (
    <Card className="glass ui-list-card--h5 inventory-h5-ledger" title={<h2 className="ui-card-heading">库存中心</h2>} extra={createAction}>
      <ErrorBanner error={list.error} onRetry={() => void list.load()} />
      {toolbar}
      {stats}
      <H5PullToRefresh onRefresh={list.load} disabled={listLoading}>
        <div className="inventory-h5-list" aria-busy={listLoading} aria-label="库存列表">
          {rows.map((row) => <H5InventoryListRow key={inventoryRowKey(row.id, row.account.id)}
            row={row} visible={visible} gameLabel={gameLabel} ageLevels={ageLevels} loading={listLoading}
            onOpen={() => open(`/business/inventory/${row.id}/${row.account.id}`)} />)}
          {listLoading && <H5ListSkeleton rows={Math.min(pageSize, 5)} />}
          {!rows.length && !listLoading && <div className="inventory-h5-list__notice">{emptyText}</div>}
        </div>
      </H5PullToRefresh>
      {!!totalCount && <Pagination size="small" className="inventory-h5-list__paging" current={page} pageSize={pageSize}
        total={totalCount} showSizeChanger showLessItems onChange={(next, size) => { list.setPage(next); list.setPageSize(size); }} />}
    </Card>
  );
}
