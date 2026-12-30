import { Segmented } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { hundredths, sumMoney } from "@/shared/lib/money";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import "./OccupiedOrdersModal.css";
import { useMemo, useRef, useCallback, useEffect, useState } from "react";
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
  const mobile = useH5Viewport();
  const [keyword, setKeyword] = useState("");
  const [sort, setSort] = useState("desc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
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
  const query = mobile ? "" : keyword.trim().toLowerCase();
  const rows = useMemo(() => {
    const items = result?.items ?? [];
    if (mobile) return items;
    return items.filter(item => item.order_no.toLowerCase().includes(query))
      .map(item => ({ item, cents: hundredths(item.amount) ?? 0n }))
      .sort((a, b) => a.cents === b.cents ? 0 : (a.cents > b.cents ? 1 : -1) * (sort === "asc" ? 1 : -1))
      .map(entry => entry.item);
  }, [result, mobile, query, sort]);
  const lastPage = Math.max(1, Math.ceil(rows.length / pageSize));
  useEffect(() => {
    if (result && !mobile && page > lastPage) setPage(lastPage);
  }, [result, mobile, page, lastPage]);
  const title = kind === "transit" ? "在途成本" : "分期资金占用";
  return <OrderDetailLauncher ref={dialog} enabled={can("order.read")} onChanged={() => { void read(); void reloadFunds(); }}>
    <BusinessActionModal open wrapClassName="occupied-orders-modal" transitionName="" maskTransitionName="" title={title + "明细"} onCancel={close}
    footer={<button className="funds-detail-link" type="button" onClick={close}>返回总览</button>}>
    <ErrorBanner error={error} onRetry={read} />
    {mobile ? result && <p>共 {result.items.length} 笔订单 · 占用合计 <MoneyText value={result.total_amount} yuan strong /></p> : <>
      {result && <div className="occupied-orders-summary" aria-live="polite">
        <span>订单 <strong>{result.items.length} 笔</strong></span>
        <span>占用合计 <MoneyText value={result.total_amount} yuan strong /></span>
        {query && <span>匹配 {rows.length} 笔 · 小计 <MoneyText value={sumMoney(rows.map(row => row.amount))} yuan strong /></span>}
      </div>}
      <div className="occupied-orders-tools">
        <SearchField aria-label="搜索占用订单号" placeholder="搜索订单号" value={keyword}
          onChange={event => { setKeyword(event.target.value); setPage(1); }} />
        <Segmented aria-label="占用金额排序" value={sort}
          options={[{ value: "desc", label: "金额降序" }, { value: "asc", label: "金额升序" }]}
          onChange={value => { setSort(value); setPage(1); }} />
      </div>
    </>}
    <DataTable rows={rows} pagination={mobile ? undefined : {
      current: Math.min(page, lastPage), pageSize, showSizeChanger: true,
      onChange: (next, size) => { setPage(next); setPageSize(size); },
    }} columns={[
      { key: "order_no", title: "订单号", dataIndex: "order_no", render: (number, row) => {
        const order = can("order.read")
          ? <button type="button" className="funds-detail-link funds-order-link" onClick={() => dialog.current?.open(row.order_id)}>{number}</button> : number;
        return mobile ? order : <span className="occupied-order-number">{order}<CopyableValue inline buttonOnly label="订单号" value={number} /></span>;
      } },
      { key: "amount", title: "占用金额", align: "right", dataIndex: "amount", render: value => <MoneyText value={value} yuan /> },
    ]} h5Summary={["order_no", "amount"]} rowKey="order_id" pageSize={10}
      loading={!result && !error} loadFailed={Boolean(error)} emptyText={query ? "没有匹配的占用订单" : "当前没有占用订单"} />
  </BusinessActionModal>
  </OrderDetailLauncher>;
}
