import { Spin } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { ordersApi } from "../../../../shared/api/orders-api/orders";
import type { Order } from "../../../../shared/api/types/orders";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { columnKey } from "../../../../shared/lib/listColumns";
import { ErrorBanner } from "../../../../shared/ui";
import { MobilePageHeader } from "../../../../shared/ui/MobileNavigation";
import type { useLedgerInlineEdit } from "../useLedgerInlineEdit";
import "./MobileOrderLedgerDetail.css";

type DetailProps = {
  orderId: number;
  orders: Order[];
  listLoading: boolean;
  columns: ColumnsType<Order>;
  editor: Pick<ReturnType<typeof useLedgerInlineEdit>, "loadLedgerDetail" | "ledgerOrderDetails" | "ledgerOrderDetailLoading" | "inlineEditId">;
  renderDetail: (order: Order) => ReactNode;
};

export function MobileOrderLedgerDetail({ orderId, orders, listLoading, columns, editor, renderDetail }: DetailProps) {
  const location = useLocation();
  const parent = location.state?.mobileParent ?? `/business/ledger${location.search}`;
  const valid = Number.isSafeInteger(orderId) && orderId > 0;
  const listed = orders.find((row) => row.id === orderId);
  const session = useRequestSession(orderId);
  const [attempt, setAttempt] = useState(0);
  const [direct, setDirect] = useState<{ id: number; order?: Order; error?: NormalizedError }>();
  useEffect(() => {
    if (!valid || listed || listLoading) return;
    // 页面外的单据也要在操作刷新列表后重读，状态和分润权限取同一台账投影。
    const token = session.start();
    void ordersApi.ledgerRow(orderId).then((order) => {
      if (!order || order.id !== orderId) throw new Error("返回的订单与当前订单不一致");
      if (session.isCurrent(token)) setDirect({ id: orderId, order });
    }).catch((cause) => {
      if (session.isCurrent(token)) setDirect({ id: orderId, error: normalizeError(cause) });
    });
    return session.invalidate;
  }, [orderId, valid, orders, listed, listLoading, attempt, session]);

  const order = listed ?? (direct?.id === orderId ? direct.order : undefined);
  const accountId = order?.account_id;
  const readDetail = useRef(editor.loadLedgerDetail);
  readDetail.current = editor.loadLedgerDetail;
  useEffect(() => {
    if (accountId != null) void readDetail.current({ id: orderId, account_id: accountId });
  }, [orderId, accountId]);

  const execution = editor.ledgerOrderDetails[orderId];
  const canShowDetail = accountId == null || (execution?.account.id === accountId
    && execution.orders.some((item) => item.order_id === orderId));
  const editing = accountId != null && editor.inlineEditId === accountId && canShowDetail;
  const detailBody = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (editing) detailBody.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [editing]);
  const loadingDetail = editor.ledgerOrderDetailLoading[orderId] !== false;
  const directError = !listed && direct?.id === orderId ? direct.error : undefined;
  const actionColumn = columns.find((column) => columnKey(column) === "actions");
  const loading = <Spin aria-label="正在加载订单详情" />;

  return (
    <section className="orders-ledger-mobile-detail mobile-drilldown-page mobile-order-detail">
      <MobilePageHeader title={editing ? "编辑订单" : "订单详情"} parent={parent} parentLabel="订单列表"
        action={order && actionColumn?.render?.(undefined, order, 0) as ReactNode} />
      {!valid ? <p role="status">未找到这条订单</p> : directError ? (
        <ErrorBanner error={directError} onRetry={() => {
          setDirect(undefined);
          setAttempt((value) => value + 1);
        }} />
      ) : !order ? loading : <>
        <dl className="orders-ledger-mobile-detail__summary">
          {columns.map((column) => {
            const key = columnKey(column);
            if (key === "actions") return null;
            const value = order[key as keyof Order];
            const content = column.render?.(value, order, 0) ?? String(value ?? "—");
            return <div key={key}><dt>{column.title as ReactNode}</dt><dd>{content as ReactNode}</dd></div>;
          })}
        </dl>
        {canShowDetail ? <div className="orders-ledger-mobile-detail__body" ref={detailBody}>{renderDetail(order)}</div> : loadingDetail ? loading : (
          <ErrorBanner error={{ message: "订单执行详情加载失败" }} onRetry={() => { void editor.loadLedgerDetail(order, true); }} />
        )}
      </>}
    </section>
  );
}
