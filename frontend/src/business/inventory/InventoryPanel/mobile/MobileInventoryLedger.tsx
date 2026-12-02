import { RightOutlined } from "@ant-design/icons";
import { Card, Pagination, Spin } from "antd";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocation, useMatch, useNavigate } from "react-router-dom";
import { useGameReferences } from "../../../../shared/hooks/useGameReferences";
import { columnKey } from "../../../../shared/lib/listColumns";
import { ErrorBanner, MoneyText } from "../../../../shared/ui";
import { MobileListFooter } from "../../../../shared/ui/ListPanelCard";
import { MobileInventoryDetail } from "./MobileInventoryDetail";
import { inventoryRowKey, type InventoryOrderRow } from "../types";
import type { InventoryController } from "../useInventoryController";
import "./MobileInventoryLedger.css";

export function MobileInventoryLedger({ list, detail, toolbar, stats, emptyText, createAction, exportAction, renderDetail, onLeaveDetail }: {
  list: InventoryController["list"];
  detail: InventoryController["detail"];
  toolbar: ReactNode;
  stats: ReactNode;
  emptyText: ReactNode;
  createAction?: ReactNode;
  exportAction: ReactNode;
  renderDetail: (row: InventoryOrderRow) => ReactNode;
  onLeaveDetail: (row: InventoryOrderRow) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const match = useMatch("/business/inventory/:orderId/:accountId");
  const { gameLabel } = useGameReferences();
  const scroll = useRef<{ key: string; top: number }>();
  const visible = new Set(list.displayColumns.map(columnKey));
  const { page, pageSize, rows, totalCount, listLoading } = list;

  useLayoutEffect(() => {
    const root = document.scrollingElement ?? document.documentElement;
    if (match) {
      root.scrollTo?.({ top: 0, behavior: "instant" });
    } else if (scroll.current?.key === location.key) {
      const { top } = scroll.current;
      // 等浏览器处理完历史导航，再恢复列表位置。
      const frame = requestAnimationFrame(() => root.scrollTo?.({ top, behavior: "instant" }));
      return () => cancelAnimationFrame(frame);
    }
  }, [match, location.key]);

  function open(row: InventoryOrderRow) {
    const root = document.scrollingElement ?? document.documentElement;
    scroll.current = { key: location.key, top: root.scrollTop };
    navigate({ pathname: `/business/inventory/${row.id}/${row.account.id}`, search: location.search }, {
      state: { mobileParent: location.pathname + location.search },
    });
  }

  if (match) return (
    <MobileInventoryDetail key={match.pathname} orderId={Number(match.params.orderId)} accountId={Number(match.params.accountId)}
      list={list} detail={detail} renderDetail={renderDetail} onLeave={onLeaveDetail} />
  );
  return (
    <Card className="glass ui-list-card--mobile inventory-mobile-ledger">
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
            type="button" onClick={() => open(row)} disabled={listLoading}>
            <span className="inventory-mobile-row__identity">{[game, account].filter(Boolean).join(" · ") || "库存详情"}</span>
            <span className="inventory-mobile-row__age">{age != null && `在手 ${age} 天`}</span>
            <span className="inventory-mobile-row__ids">{identifiers}</span>
            {visible.has("cost_amount") && <span className="inventory-mobile-row__cost">成本 <MoneyText value={row.cost_amount} /></span>}
            <RightOutlined className="inventory-mobile-row__arrow" aria-hidden />
          </button>;
        })}
        {listLoading && <div className="inventory-mobile-list__notice" role="status"><Spin size="small" /> 正在加载库存…</div>}
        {!rows.length && !listLoading && <div className="inventory-mobile-list__notice">{emptyText}</div>}
      </div>
      {!!totalCount && <Pagination size="small" className="inventory-mobile-list__paging" current={page} pageSize={pageSize}
        total={totalCount} showSizeChanger showLessItems onChange={(next, size) => { list.setPage(next); list.setPageSize(size); }} />}
      <MobileListFooter createAction={createAction} exportAction={exportAction} />
    </Card>
  );
}
