import { ReloadOutlined } from "@ant-design/icons";
import { preloadLedgerDetail } from "@/business/shared/order_detail/LedgerOrderDetail";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { useIdlePreload } from "@/shared/hooks/useIdlePreload";
import { useEffect, useMemo, useState } from "react";
import { Input, Pagination, Segmented, Skeleton, Empty } from "antd";
import { type NormalizedError, normalizeError } from "@/shared/api/client";
import { proofChecksApi, type ProofAction, type ProofCheck, type ProofIssue } from "@/shared/api/proofChecks.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { useSession } from "@/shared/state/session";
import { ErrorBanner, MoneyText, PermissionButton, StatusTag } from "@/shared/ui";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { lazyForm } from "@/shared/ui/LazyForm";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { CashflowRecordLink } from "../cashflow/CashflowRecordLink";
import { CashflowProof } from "../shared/ProofGallery";
import "./ProofCheckPanel.css";

const OrderEdit = lazyForm(() => import("@/business/orders/ledger/OrderEditDialog").then(m => m.OrderEditDialog), "编辑订单");
const OrderDetail = lazyForm(() => import("@/business/shared/order_detail/OrderDetailDialog").then(m => m.OrderDetailDialog), "订单详情");
const labels = { mismatch: "金额不符", duplicate: "疑似重复", unreadable: "金额未识别", missing: "缺少必填凭证" };
const issueOptions = Object.entries(labels).map(([value, label]) => ({ value, label }));
const pageSize = 10;

function Comparison({ row }: { row: ProofCheck }) {
  return <div className="proof-check__amounts">
    <div>流水金额<MoneyText value={row.amount} yuan strong /></div>
    <div>凭证金额<MoneyText value={row.proof_amount} yuan emptyText="待核对" /></div>
    <div className={row.issues.includes("mismatch") ? "proof-check__difference" : undefined}>差额<MoneyText value={row.difference} yuan emptyText="—" tone="auto" /></div>
  </div>;
}

function ReviewDialog({ row, action, onClose, onDone }: {
  row: ProofCheck; action: ProofAction; onClose: () => void; onDone: () => void;
}) {
  const notify = action === "notify";
  const [reason, setReason] = useState("");
  const write = useAsyncAction();
  const session = useRequestSession(row.version);
  const submit = () => void write.run(async () => {
    const token = session.start();
    await proofChecksApi.process(row, action, reason.trim());
    if (session.isCurrent(token)) onDone();
  });
  return <FeatureModal open presentation="notice" maskClosable={false} wrapClassName="heijin-fast-confirm" title={(notify ? "通知核实 · " : "核实无误 · ") + row.flow_no}
    onCancel={onClose} confirmLoading={write.pending} centered width={480}
    footer={<><LocalActionButton disabled={write.pending} onDismiss={onClose}>取消</LocalActionButton>
      <PermissionButton data-press-feedback permission="reconciliation.resolve" type="primary" loading={write.pending} onClick={submit}>
        {notify ? "确认通知" : "确认无误"}
      </PermissionButton></>}>
    <div className="proof-check__body">
      <ErrorBanner error={write.error} />
      <Comparison row={row} />
      <span>{notify ? "将发送到这笔流水录入人的首页「我的消息」，异常仍保留在待核实列表。" :
        "已对照原图核实无误？确认后将解除这笔异常提醒，流水金额保持不变。"}</span>
      {!notify && <Input.TextArea aria-label="核实说明" placeholder="核实说明（选填）" maxLength={300}
        disabled={write.pending} value={reason} onChange={e => setReason(e.target.value)} />}
    </div>
  </FeatureModal>;
}

export function ProofCheckPanel({ number, clear, initialReviewed = false }: { number?: string; initialReviewed?: boolean; clear: () => void }) {
  const { can, dataOwnerKey } = useSession();
  const [reviewed, setReviewed] = useState(initialReviewed);
  const [issue, setIssue] = useState<ProofIssue>();
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ items: ProofCheck[]; total: number; key: string }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<NormalizedError>();
  const [target, setTarget] = useState<{ row: ProofCheck; action: ProofAction }>();
  const [order, setOrder] = useState<{ id: number; accountId?: number; orderType?: string }>();
  const key = JSON.stringify([dataOwnerKey, reviewed, issue, number, page]);
  const session = useRequestSession(key);
  const reload = () => setRevision(n => n + 1);
  useEffect(() => {
    const { token, signal } = session.startRead();
    setLoading(true);
    setError(undefined);
    void proofChecksApi.list({ reviewed, issue, flow_no: number, limit: pageSize, offset: (page - 1) * pageSize }, signal)
      .then(data => {
        if (!session.isCurrent(token)) return;
        if (!data.items.length && page > 1) setPage(Math.max(1, Math.ceil(data.total / pageSize)));
        else { setResult({ ...data, key }); setLoading(false); }
      }).catch(err => { if (session.isCurrent(token)) { setError(normalizeError(err)); setLoading(false); } });
  }, [session, key, number, issue, reviewed, page, revision]);
  const data = result?.key === key && !error ? result : undefined;
  // 只在当前页有可编辑异常时预热代码和该表单配置。订单内容在点击后读。
  const editable = !reviewed && can("order.update") && can("order.read")
    ? data?.items.find(row => row.order_id && row.account_id) : undefined;
  const scope = editable?.order_no?.slice(0, 2);
  // 通知核实属于写入，会清空 GET 缓存。返回同一笔时重新准备配置。
  const notified = editable?.notified;
  const warmEditor = useMemo(() => [
    OrderEdit.preload, preloadLedgerDetail,
    ...["INVEDIT", scope].flatMap(code => code ? [
      () => orderFormFieldsApi.list(code, true), () => orderFormFieldsApi.listSectionLabels(code),
    ] : []),
  ], [scope, notified]);
  useIdlePreload(!!editable && !loading, warmEditor);
  return <ListPanelCard title="凭证核对" className="proof-check" hideTitle>
    <div className="proof-check__toolbar">
      <Segmented value={reviewed ? "已核实" : "待核实"} options={["待核实", "已核实"]}
        onChange={value => { setReviewed(value === "已核实"); setPage(1); }} />
      <ToolbarSelect aria-label="凭证异常类型" placeholder="全部异常" options={issueOptions} allowClear
        value={issue} onChange={value => { setIssue(value as ProofIssue | undefined); setPage(1); }} />
      {number && <LocalActionButton type="link" onView={clear}>查看全部</LocalActionButton>}
      <LocalActionButton aria-label="刷新凭证核对" icon={<ReloadOutlined spin={loading} />} disabled={loading} onRetry={reload} />
    </div>
    <ErrorBanner error={error} onRetry={reload} />
    {!data && !error && <Skeleton active title={false} paragraph={{ rows: 3 }} />}
    {data && <div aria-busy={loading} ref={el => { if (el) el.inert = loading; }}>{data.total ? <>
      <div className="proof-check__hint">共 {data.total} 笔 · 差额为凭证金额减流水金额</div>
      {data.items.map(row => <article className="proof-check__row" key={row.flow_no}>
        <div className="proof-check__body">
          <div className="proof-check__line">
            <CashflowRecordLink number={row.flow_no} poolName={row.pool_name} poolId={row.pool_id} studio={row.ledger_type === "STUDIO"} />
            {row.order_id && row.order_no && <PermissionButton type="link" size="small" permission="order.read"
              onClick={() => setOrder({ id: row.order_id! })}>{row.order_no}</PermissionButton>}
          </div>
          <span className="muted">{row.occurred_on} · {row.pool_name}</span>
          <div className="proof-check__line">
            {row.issues.map(code => <StatusTag key={code} status={code} label={labels[code]} color={reviewed ? "default" : "error"} />)}
            {row.proof_files.length > 0 && <CashflowProof number={row.flow_no} studio={row.ledger_type === "STUDIO"} files={row.proof_files} />}
          </div>
        </div>
        <div className="proof-check__body">
          <Comparison row={row} />
          {row.proof_amount == null && row.proof_files.some(f => f.amounts.length) && <span className="muted">
            {row.proof_files.map((f, i) => "图" + (i + 1) + " 候选 " + (f.amounts.join(" / ") || "未识别")).join(" · ")}
          </span>}
        </div>
        {reviewed ? <div className="proof-check__body">已核实 · {row.reviewed_by}
          <span className="muted">{formatDateTimeMinute(row.reviewed_at)}</span>{row.reason}</div> :
          <div className="proof-check__actions">
            {row.notified ? <span className="muted">已通知录入人</span> :
              <PermissionButton data-press-feedback permission="reconciliation.resolve" onClick={() => setTarget({ row, action: "notify" })}>通知核实</PermissionButton>}
            <PermissionButton data-press-feedback type="primary" permission="reconciliation.resolve" onClick={() => setTarget({ row, action: "confirm" })}>核实无误</PermissionButton>
            {row.order_id && row.account_id && can("order.read") && <PermissionButton data-press-feedback type="link" permission="order.update"
              onClick={() => setOrder({ id: row.order_id!, accountId: row.account_id!, orderType: row.order_no?.slice(0, 2) })}>有误，去更改</PermissionButton>}
          </div>}
      </article>)}
      <Pagination hideOnSinglePage current={page} total={data.total} pageSize={pageSize} showSizeChanger={false} onChange={setPage} />
    </> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={reviewed ? "暂无已核实记录" : "暂无待核实的凭证异常"}>
      {issue && <LocalActionButton onResetFilter={() => setIssue(undefined)}>清空筛选</LocalActionButton>}
    </Empty>}</div>}
    {target && <ReviewDialog {...target} onClose={() => setTarget(undefined)} onDone={() => { setTarget(undefined); reload(); }} />}
    {order && (order.accountId ? <OrderEdit key={order.id} orderId={order.id} accountId={order.accountId} orderType={order.orderType} onClose={() => setOrder(undefined)}
      onSaved={() => { setOrder(undefined); reload(); }} /> :
      <OrderDetail key={order.id} orderId={order.id} onClose={() => setOrder(undefined)} onChanged={reload} />)}
  </ListPanelCard>;
}
