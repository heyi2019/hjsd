import { useRef, useCallback, useEffect, useState } from "react";
import { OrderDetailLauncher, type OrderDetailHandle } from "@/business/shared/order_detail/OrderDetailLauncher";
import { useSession } from "@/shared/state/session";
import { poolsApi } from "@/shared/api/pools.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";

export type OccupationKind = "transit" | "installment";

export function OccupiedOrdersModal({ kind, close, reloadFunds }: { kind: OccupationKind; close: () => void; reloadFunds: () => Promise<void> }) {
  const { can } = useSession();
  const dialog = useRef<OrderDetailHandle>(null);
  const session = useRequestSession(kind);
  const [result, setResult] = useState<Awaited<ReturnType<typeof poolsApi.occupiedOrders>>>();
  const [error, setError] = useState<NormalizedError>();
  const read = useCallback(async () => {
    const token = session.start();
    setError(undefined);
    setResult(undefined);
    try {
      const rows = await poolsApi.occupiedOrders(kind);
      if (session.isCurrent(token)) setResult(rows);
    } catch (cause) {
      if (session.isCurrent(token)) setError(normalizeError(cause));
    }
  }, [kind, session]);
  useEffect(() => { void read(); }, [read]);
  const title = kind === "transit" ? "在途成本" : "分期资金占用";
  return <OrderDetailLauncher ref={dialog} enabled={can("order.read")} onChanged={() => { void read(); void reloadFunds(); }}>
    <BusinessActionModal open title={title + "明细"} onCancel={close}
    footer={<button className="funds-detail-link" type="button" onClick={close}>返回总览</button>}>
    <ErrorBanner error={error} onRetry={read} />
    {result && <p>共 {result.items.length} 笔订单 · 占用合计 <MoneyText value={result.total_amount} yuan strong /></p>}
    <DataTable rows={result?.items ?? []} columns={[
      { key: "order_no", title: "订单号", dataIndex: "order_no", render: (number, row) => can("order.read")
        ? <button type="button" className="funds-detail-link funds-order-link" onClick={() => dialog.current?.open(row.order_id)}>{number}</button> : number },
      { key: "amount", title: "占用金额", align: "right", dataIndex: "amount", render: value => <MoneyText value={value} yuan /> },
    ]} h5Summary={["order_no", "amount"]} rowKey="order_id" pageSize={10}
      loading={!result && !error} loadFailed={Boolean(error)} emptyText="当前没有占用订单" />
  </BusinessActionModal>
  </OrderDetailLauncher>;
}
