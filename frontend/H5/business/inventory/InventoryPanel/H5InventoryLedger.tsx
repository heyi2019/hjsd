import { Card } from "antd";
import { startTransition, useRef, type ReactNode } from "react";
import { Navigate, useLocation, useMatch } from "react-router-dom";
import { INVENTORY_DETAIL_PATH } from "@/business/businessCenter";
import { customIcon } from "@/shared/ui/game_icon/GameIcon";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { parseInventoryAgeLevels } from "@/shared/lib/inventory/inventoryAgeLevels";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { ErrorBanner } from "@/shared/ui";
import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { useH5ListNavigation } from "@h5/shared/ui/useH5ListNavigation";
import { H5CardList } from "@h5/shared/ui/H5CardList";
import { visibleFieldKeys } from "@h5/shared/ui/H5TableRecord";
import { renderLedgerActions } from "@h5/business/shared/order_detail/H5LedgerSummary";
import { H5InventoryListRow } from "./H5InventoryListRow";
import { H5InventoryDetail, type H5InventoryDetailList, type H5InventoryDetailState } from "./H5InventoryDetail";
import { inventoryRowKey, type InventoryOrderRow } from "@/business/inventory/InventoryPanel/types";
import type { InventoryController } from "@/business/inventory/InventoryPanel/useInventoryController";
import "./H5InventoryLedger.css";

export function H5InventoryLedger({ canReadOrder, list, detail, toolbar, stats, emptyText, renderDetail, onLeaveDetail }: {
  canReadOrder: boolean;
  list: H5InventoryDetailList & Pick<InventoryController["list"], "page" | "pageSize" | "totalCount" | "setPage" | "setPageSize">;
  detail: H5InventoryDetailState;
  toolbar: ReactNode;
  stats: ReactNode;
  emptyText: ReactNode;
  renderDetail: (row: InventoryOrderRow) => ReactNode;
  onLeaveDetail: (row: InventoryOrderRow) => void;
}) {
  const match = useMatch(INVENTORY_DETAIL_PATH);
  const { search } = useLocation();
  const open = useH5ListNavigation(match?.pathname);
  const opening = useRef<string | null>(null);
  const openRow = (row: InventoryOrderRow) => {
    const path = `/business/inventory/${row.id}/${row.account.id}`;
    opening.current = path;
    open(path);
    // 点击时就启动本次读取，重进时重新核实库存状态。详情页沿用同一份请求和错误状态。
    startTransition(() => { void detail.loadOrderExecution(row.id, row.account.id, true); });
  };
  const { gameLabel, data: games } = useGameReferences();
  const ageLevels = parseInventoryAgeLevels(useOptionSet("BUSINESS_OVERVIEW_REMINDERS"));
  const visible = visibleFieldKeys(list.displayColumns);
  const { page, pageSize, rows, totalCount, listLoading } = list;

  if (match && !canReadOrder) return <Navigate replace to={{ pathname: "/business/inventory", search }} />;
  // 保留发起导航的按钮，返回时可在原节点恢复焦点与滚动。直达详情不挂载列表。
  const cards = !match && (
    <Card className="glass ui-list-card--h5 inventory-h5-ledger">
      <ErrorBanner error={list.error} onRetry={() => void list.load()} />
      {toolbar}
      {stats}
      <H5CardList rows={rows} page={page} pageSize={pageSize} total={totalCount} loading={listLoading}
        className="inventory-h5-list" label="库存列表" emptyText={emptyText} onReload={list.load}
        onPageChange={(next, size) => { list.setPage(next); list.setPageSize(size); }}>
        {row => <H5InventoryListRow key={inventoryRowKey(row.id, row.account.id)}
          row={row} icon={customIcon(games, row.account_game_type || row.account_game_type_label)} visible={visible} gameLabel={gameLabel} ageLevels={ageLevels} loading={listLoading}
          actions={canReadOrder ? null : renderLedgerActions(list.displayColumns, row)}
          onOpen={canReadOrder ? () => openRow(row) : undefined} />}
      </H5CardList>
    </Card>
  );
  return <>
    <div hidden={Boolean(match)}>
      <RetainedPanel active={!match} viewOnly>{cards}</RetainedPanel>
    </div>
    {match && <H5InventoryDetail key={match.pathname} opening={opening} orderId={Number(match.params.orderId)} accountId={Number(match.params.accountId)}
      list={list} detail={detail} renderDetail={renderDetail} onLeave={onLeaveDetail} />}
  </>;
}
