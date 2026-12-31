import { proofSummary } from "@/shared/lib/proofSummary";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "@h5/finance/reconciliation/H5ProofCheckPanel.css";
import { BankOutlined, CalendarOutlined, ReloadOutlined } from "@ant-design/icons";
import { preloadLedgerDetail } from "@/business/shared/order_detail/LedgerOrderDetail";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { useIdlePreload } from "@/shared/hooks/useIdlePreload";
import { useEffect, useMemo, useState } from "react";
import type { ColumnsType } from "antd/es/table";
import { useListDefaults, useListViewColumns } from "@/shared/lib/lists/listColumns";
import { ListPagination } from "@/shared/ui/lists/ListPagination";
import { H5Actions } from "@h5/shared/ui/H5Actions";
import { Input, Space, Tabs, Skeleton, Empty } from "antd";
import { type NormalizedError, normalizeError } from "@/shared/api/client";
import { proofChecksApi, type ProofAction, type ProofCheck, type ProofIssue } from "@/shared/api/proofChecks.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { useSession } from "@/shared/state/session";
import { DataTable, ErrorBanner, MoneyText, PermissionButton, StatusTag } from "@/shared/ui";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { lazyForm } from "@/shared/ui/LazyForm";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { SearchInput } from "@/shared/ui/filters/SearchInput";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { CashflowRecordLink } from "../cashflow/CashflowRecordLink";
import { CashflowProof } from "../shared/ProofGallery";
import "./ProofCheckPanel.css";

const OrderEdit = lazyForm(() => import("@/business/orders/ledger/OrderEditDialog").then(m => m.OrderEditDialog), "编辑订单");
const OrderDetail = lazyForm(() => import("@/business/shared/order_detail/OrderDetailDialog").then(m => m.OrderDetailDialog), "订单详情");
const labels = { mismatch: "金额不符", duplicate: "疑似重复", unreadable: "金额未识别", missing: "缺少必填凭证" };
const issueOptions = Object.entries(labels).map(([value, label]) => ({ value, label }));


function Comparison({ row }: { row: ProofCheck }) {
  return <div className="proof-check__amounts">
    <div><span>流水金额</span><MoneyText value={row.amount} yuan strong /></div>
    <div><span>{row.proof_files.length > 1 ? "凭证合计" : "凭证金额"}</span><MoneyText value={row.proof_amount} yuan emptyText="待核对" /></div>
    <div className={row.issues.includes("mismatch") ? "proof-check__difference" : undefined}><span>差额</span><MoneyText value={row.difference} yuan emptyText="—" /></div>
  </div>;
}

function ReviewDialog({ row, action, onClose, onDone }: {
  row: ProofCheck; action: ProofAction; onClose: () => void; onDone: () => void;
}) {
  const notify = action === "notify";
  const mobile = useH5Viewport();
  const [reason, setReason] = useState("");
  const write = useAsyncAction();
  const session = useRequestSession(row.version);
  const submit = () => void write.run(async () => {
    const token = session.start();
    await proofChecksApi.process(row, action, reason.trim());
    if (session.isCurrent(token)) onDone();
  });
  return <FeatureModal open presentation={notify || mobile ? "notice" : "editor"} maskClosable={false} wrapClassName="heijin-fast-confirm" title={(notify ? "通知核实 · " : "核实无误 · ") + row.flow_no}
    onCancel={onClose} confirmLoading={write.pending} centered width={480}
    footer={<><LocalActionButton disabled={write.pending} onDismiss={onClose}>取消</LocalActionButton>
      <PermissionButton data-press-feedback permission="reconciliation.resolve" type="primary" loading={write.pending} onClick={submit}>
        {notify ? "确认通知" : "确认无误"}
      </PermissionButton></>}>
    <div className="proof-check__body proof-check__confirm">
      <ErrorBanner error={write.error} />
      <Comparison row={row} />
      <span>{notify ? "将发送到这笔流水录入人的首页「我的消息」，异常仍保留在待核实列表。" :
        "已对照原图核实无误？确认后将解除这笔异常提醒，流水金额保持不变。"}</span>
      {!notify && <label className="proof-check__note">核实说明（选填）<Input.TextArea aria-label="核实说明" maxLength={300}
        disabled={write.pending} value={reason} onChange={e => setReason(e.target.value)} /></label>}
    </div>
  </FeatureModal>;
}

export function ProofCheckPanel({ number, clear, initialReviewed = false }: { number?: string; initialReviewed?: boolean; clear: () => void }) {
  const { can, dataOwnerKey } = useSession();
  const mobile = useH5Viewport();
  const single = Boolean(number);
  const desktopList = !mobile && !single;
  const { arrange } = useListViewColumns("PROOF_CHECKS", desktopList);
  const { pageSize, setPageSize, ready } = useListDefaults("PROOF_CHECKS", 10, desktopList);
  const waitingForDefaults = desktopList && !ready;
  const [search, setSearch] = useState(number ?? "");
  const [flow, setFlow] = useState(number);
  const [reviewed, setReviewed] = useState(initialReviewed);
  const [issue, setIssue] = useState<ProofIssue>();
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ items: ProofCheck[]; total: number; key: string }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<NormalizedError>();
  const [target, setTarget] = useState<{ row: ProofCheck; action: ProofAction }>();
  const [order, setOrder] = useState<{ id: number; accountId?: number; orderType?: string }>();
  const key = JSON.stringify([dataOwnerKey, reviewed, issue, flow, page, pageSize]);
  const session = useRequestSession(key);
  const reload = () => setRevision(n => n + 1);
  useEffect(() => {
    if (waitingForDefaults) return;
    const { token, signal } = session.startRead();
    setLoading(true);
    setError(undefined);
    void proofChecksApi.list({ reviewed, issue, flow_no: flow, limit: pageSize, offset: (page - 1) * pageSize }, signal)
      .then(data => {
        if (!session.isCurrent(token)) return;
        if (!data.items.length && page > 1) setPage(Math.max(1, Math.ceil(data.total / pageSize)));
        else { setResult({ ...data, key }); setLoading(false); }
      }).catch(err => { if (session.isCurrent(token)) { setError(normalizeError(err)); setLoading(false); } });
  }, [session, key, flow, issue, reviewed, page, pageSize, revision, waitingForDefaults]);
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
  const canResolve = can("reconciliation.resolve");
  const canEdit = can("order.read") && can("order.update");
  const showActions = reviewed || canResolve || (canEdit && data?.items.some(row => row.order_id && row.account_id));
  const applySearch = (value: string) => {
    const next = value.trim().toUpperCase();
    setSearch(next);
    setFlow(next || undefined);
    setPage(1);
  };
  const orderLink = (row: ProofCheck) => row.order_id && row.order_no && can("order.read")
    ? <PermissionButton type="link" size="small" permission="order.read"
        onClick={() => setOrder({ id: row.order_id! })}>{row.order_no}</PermissionButton> : null;
  const flowLink = (row: ProofCheck) => <CashflowRecordLink number={row.flow_no} poolName={row.pool_name}
    poolId={row.pool_id} studio={row.ledger_type === "STUDIO"} />;
  const issues = (row: ProofCheck) => <div className="proof-check__issues">
    {row.issues.map(code => <StatusTag key={code} status={code} label={labels[code]} color={reviewed ? "default" : "error"} />)}
    {!reviewed && row.notified && <span className="muted">已通知录入人</span>}
  </div>;
  const actions = (row: ProofCheck) => {
    if (reviewed) return <div className="proof-check__body">已核实 · {row.reviewed_by}
      <span className="muted">{formatDateTimeMinute(row.reviewed_at)}</span>{row.reason}</div>;
    const edit = canEdit && row.order_id && row.account_id;
    if (!canResolve && !edit) return null;
    const Group = mobile ? H5Actions : Space;
    const size = desktopList ? "small" : "middle";
    return <Group className="proof-check__actions">
      {canResolve && !row.notified && <PermissionButton size={size} data-press-feedback permission="reconciliation.resolve"
        onClick={() => setTarget({ row, action: "notify" })}>通知核实</PermissionButton>}
      {canResolve && <PermissionButton size={size} data-press-feedback permission="reconciliation.resolve"
        onClick={() => setTarget({ row, action: "confirm" })}>核实无误</PermissionButton>}
      {!!edit && <PermissionButton size={size} data-press-feedback type="primary" permission="order.update"
        onClick={() => setOrder({ id: row.order_id!, accountId: row.account_id!, orderType: row.order_no?.slice(0, 2) })}>有误，去更改</PermissionButton>}
    </Group>;
  };
  const files = (row: ProofCheck) => {
    if (!row.proof_files.length) return null;
    const images = proofSummary(row);
    return <div className="proof-check__files">
      <CashflowProof number={row.flow_no} studio={row.ledger_type === "STUDIO"} files={row.proof_files} />
      <div className="proof-check__breakdown muted">
        {images.map(label => <span key={label}>{label}</span>)}
      </div>
    </div>;
  };
  const columns: ColumnsType<ProofCheck> = [
    { key: "order_no", title: "订单号", render: (_, row) => orderLink(row) ?? "—" },
    { key: "flow_no", title: "流水号", render: (_, row) => flowLink(row) },
    { key: "occurred_on", title: "日期", dataIndex: "occurred_on" },
    { key: "pool_name", title: "资金账户", dataIndex: "pool_name" },
    { key: "amount", title: "流水金额", align: "right", render: (_, row) => <MoneyText value={row.amount} yuan strong /> },
    { key: "proof_amount", title: "凭证金额", align: "right", render: (_, row) => <MoneyText value={row.proof_amount} yuan emptyText="待核对" strong /> },
    { key: "difference", title: "差额", align: "right", render: (_, row) => <span className={row.issues.includes("mismatch") ? "proof-check__difference" : undefined}><MoneyText value={row.difference} yuan strong emptyText="—" /></span> },
    { key: "issues", title: "异常类型", render: (_, row) => issues(row) },
    { key: "proof_files", title: "凭证", render: (_, row) => files(row) ?? "—" },
    { key: "actions", title: "操作", render: (_, row) => actions(row) },
  ];
  const visibleColumns = arrange(columns).filter(column => column.key !== "actions" || showActions)
    .map(column => reviewed && column.key === "actions" ? { ...column, title: "核实记录" } : column);
  const heading = single ? <div className="proof-check__heading">
    <strong>{reviewed ? "已核实凭证" : "待核实凭证"}</strong>
    <LocalActionButton type="link" onView={clear}>查看全部</LocalActionButton>
  </div> : <Tabs activeKey={reviewed ? "reviewed" : "pending"}
      items={[{ key: "pending", label: <>待核实{!reviewed && data && <span> {data.total}</span>}</> }, { key: "reviewed", label: "已核实" }]}
      onChange={value => { setReviewed(value === "reviewed"); setPage(1); }}
      tabBarExtraContent={<LocalActionButton type="text" aria-label="刷新凭证核对" icon={<ReloadOutlined spin={loading} />}
        disabled={loading} onRetry={reload}>刷新</LocalActionButton>} />;
  const query = <SearchInput aria-label="搜索流水号" searchButtonLabel="查询凭证流水" placeholder="搜索完整流水号" maxLength={32} allowClear value={search}
        onSearch={applySearch}
        onChange={event => { const value = event.target.value; if (value) setSearch(value); else applySearch(""); }} />;
  return <ListPanelCard title="凭证核对" className="proof-check" hideTitle notices={heading}
    primaryControl={!single && query} activeFilterCount={issue ? 1 : 0}
    filters={!single && <><ToolbarSelect aria-label="凭证异常类型" placeholder="全部异常" options={issueOptions} allowClear
        value={issue} onChange={value => { setIssue(value as ProofIssue | undefined); setPage(1); }} />
      {flow && <LocalActionButton type="link" onView={() => applySearch("")}>查看全部</LocalActionButton>}</>}>
    <ErrorBanner error={error} onRetry={reload} />
    {!data && !error && <Skeleton active title={false} paragraph={{ rows: 3 }} />}
    {data && <div aria-busy={loading} ref={el => { if (el) el.inert = loading; }}>{data.total ? <>
      {desktopList ? <DataTable<ProofCheck> columns={visibleColumns} rows={data.items} rowKey="flow_no"
        controlledPaging page={page} total={data.total} pageSize={pageSize}
        pagination={data.total <= 10 ? false : undefined}
        onPageChange={(next, size) => { setPageSize(size); setPage(size === pageSize ? next : 1); }} /> :
        <div className={mobile ? "proof-check__cards" : "proof-check__detail"}>
          {data.items.map(row => <article className="proof-check__row" key={row.flow_no}>
            <div className="proof-check__links">{orderLink(row)}{flowLink(row)}</div>
            {issues(row)}
            <Comparison row={row} />
            <div className="proof-check__date">
              <span>{mobile && <CalendarOutlined />} {row.occurred_on}</span>
              <span className="muted">{mobile && <BankOutlined />} {row.pool_name}</span>
            </div>
            {files(row)}
            {showActions && actions(row)}
          </article>)}
        </div>}
      {mobile && !single && data.total > pageSize && <ListPagination current={page} total={data.total}
        pageSize={pageSize} showSizeChanger={false} onChange={setPage} />}
    </> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={reviewed ? "暂无已核实记录" : "暂无待核实的凭证异常"}>
      {issue && <LocalActionButton onResetFilter={() => setIssue(undefined)}>清空筛选</LocalActionButton>}
    </Empty>}</div>}
    {target && <ReviewDialog {...target} onClose={() => setTarget(undefined)} onDone={() => { setTarget(undefined); reload(); }} />}
    {order && (order.accountId ? <OrderEdit key={order.id} orderId={order.id} accountId={order.accountId} orderType={order.orderType} onClose={() => setOrder(undefined)}
      onSaved={() => { setOrder(undefined); reload(); }} /> :
      <OrderDetail key={order.id} orderId={order.id} onClose={() => setOrder(undefined)} onChanged={reload} />)}
  </ListPanelCard>;
}
