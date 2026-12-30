import { H5AccountSummary, accountSummaryKeys } from "@h5/business/shared/order_detail/H5AccountSummary";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { ordersApi } from "@/shared/api/orders-api/orders";
import type { Order } from "@/shared/api/types/orders";
import { inventoryIdentifierValues } from "@/business/shared/inventory/inventoryIdentifiers";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { DetailLoading } from "@/shared/ui/PageLoading";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import { useH5ListParent } from "@h5/shared/ui/useH5ListNavigation";
import { H5LedgerSummary, renderLedgerActions } from "@h5/business/shared/order_detail/H5LedgerSummary";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { fieldsOf, isActionColumn, RecordFields, summaryFields } from "@h5/shared/ui/H5TableRecord";
import { columnKey } from "@/shared/lib/lists/listColumns";
import type { useLedgerInlineEdit } from "@/business/orders/ledger/actions/useLedgerInlineEdit";
import "./H5OrderLedgerDetail.css";

const SUMMARY_FIELDS = [
  "stock_no", "order_no", "customers", "inventory_entry_at", "inventory_operator", "cost_amount",
  "in_hand_time", "business_mode", "inventory_type", "status", "sale_at", "sale_amount", "sale_operator",
  "account_status", "allocation_status",
];

type DetailProps = {
  orderId: number;
  orders: Order[];
  listLoading: boolean;
  columns: ColumnsType<Order>;
  editor: Pick<ReturnType<typeof useLedgerInlineEdit>, "loadLedgerDetail" | "ledgerOrderDetails" | "ledgerOrderDetailLoading" | "inlineEditId">;
  renderDetail: (order: Order) => ReactNode;
};

export function H5OrderLedgerDetail({ orderId, orders, listLoading, columns, editor, renderDetail }: DetailProps) {
  const parent = useH5ListParent("/business/ledger");
  const valid = Number.isSafeInteger(orderId) && orderId > 0;
  const listed = orders.find((row) => row.id === orderId);
  const session = useRequestSession(orderId);
  const [attempt, setAttempt] = useState(0);
  const [direct, setDirect] = useState<{ id: number; order?: Order; error?: NormalizedError }>();
  // 跨中心直达时列表与单行并行。仅在首次列表加载期间复用单行请求，
  // 后续操作触发的刷新仍须在列表完成后重新核对状态和分润权限。
  const initialRead = useRef<{ id: number; attempt: number; result: Promise<Order> }>();
  const firstList = useRef(orders.length === 0);
  useEffect(() => {
    if (!valid || listed) {
      firstList.current = false;
      initialRead.current = undefined;
      return;
    }
    if (listLoading && !firstList.current) return;
    // 页面外的单据也要在操作刷新列表后重读，状态和分润权限取同一台账投影。
    const token = session.start();
    const previous = initialRead.current;
    const result = previous?.id === orderId && previous.attempt === attempt
      ? previous.result : ordersApi.ledgerRow(orderId);
    if (firstList.current) {
      initialRead.current = { id: orderId, attempt, result };
      if (!listLoading && previous) firstList.current = false;
    }
    if (!firstList.current) initialRead.current = undefined;
    void result.then((order) => {
      if (!order || order.id !== orderId) throw new Error("返回的订单与当前订单不一致");
      if (session.isCurrent(token)) setDirect({ id: orderId, order });
    }).catch((cause) => {
      if (session.isCurrent(token)) setDirect({ id: orderId, error: normalizeError(cause) });
    }).finally(() => {
      if (!listLoading && session.isCurrent(token)) {
        firstList.current = false;
        initialRead.current = undefined;
      }
    });
    return session.invalidate;
  }, [orderId, valid, orders, listed, listLoading, attempt, session]);

  const order = listed ?? (direct?.id === orderId ? direct.order : undefined);
  const fields = fieldsOf(columns).filter(field => !isActionColumn(field) && columnKey(field) !== "operation_operator");
  const orderSummaryKeys = accountSummaryKeys(order);
  const visible = new Set(fields.map(columnKey));
  const primaryFields = summaryFields(fields, SUMMARY_FIELDS);
  const otherFields = fields.filter(field => !primaryFields.includes(field) && !orderSummaryKeys.includes(columnKey(field)));
  const summaryColumns = primaryFields.map(field => {
    switch (columnKey(field)) {
      case "sale_operator": return { ...field, title: "售出操作人" };
      case "sale_amount": return { ...field, title: "售卖金额" };
      default: return field;
    }
  });
  const accountId = order?.account_id;
  const [requested, setRequested] = useState<{ orderId: number; accountId: number }>();
  const readDetail = useRef(editor.loadLedgerDetail);
  readDetail.current = editor.loadLedgerDetail;
  useEffect(() => {
    setRequested(accountId == null ? undefined : { orderId, accountId });
    if (accountId != null) void readDetail.current({ id: orderId, account_id: accountId });
  }, [orderId, accountId]);

  const execution = editor.ledgerOrderDetails[orderId];
  const canShowDetail = accountId == null || (execution?.account.id === accountId
    && execution.orders.some((item) => item.order_id === orderId));
  const editing = accountId != null && editor.inlineEditId === accountId && canShowDetail;
  // 请求结束后加载标记会被删除。首次发起前与失败后都没有标记，按订单和账号区分。
  const loadingDetail = requested?.orderId !== orderId || requested.accountId !== accountId
    || Boolean(editor.ledgerOrderDetailLoading[orderId]);
  const directError = !listed && direct?.id === orderId ? direct.error : undefined;
  const parentLabel = parent.startsWith("/funds") ? "资金明细" : parent.startsWith("/business/collections") ? "分期与回款" : "订单列表";

  return (
    <H5DetailPage inlineHeading className="orders-ledger-h5-detail h5-order-detail h5-detail-flow" title={editing ? "编辑订单" : "订单详情"}
      parent={parent} parentLabel={parentLabel}
      action={renderLedgerActions(columns, order)} emptyText="未找到这条订单"
      loading={valid && !order && !directError} error={directError} onRetry={() => {
        setDirect(undefined);
        setAttempt((value) => value + 1);
      }}>
      {valid && order && <>
        <H5AccountSummary order={order} number={order.order_no} cost={order.cost_amount} visible={visible} />
        <H5LedgerSummary exclude={orderSummaryKeys} splitTime columns={summaryColumns} row={order}
          copyValues={inventoryIdentifierValues(order.stock_no, order.order_no)} />
        {canShowDetail ? <div className="orders-ledger-h5-detail__body">{renderDetail(order)}</div>
          : loadingDetail ? <DetailLoading compact message="正在加载订单明细…" />
          : <ErrorBanner error={{ message: "订单执行详情加载失败" }} onRetry={() => { void editor.loadLedgerDetail(order, true); }} />}
        {otherFields.length > 0 && (canShowDetail || !loadingDetail) && <H5Disclosure key={orderId} defaultOpen className="h5-detail-group" summary="更多订单信息">
          <RecordFields className="h5-detail-fields" fields={otherFields} row={order} index={0} />
        </H5Disclosure>}
      </>}
    </H5DetailPage>
  );
}
