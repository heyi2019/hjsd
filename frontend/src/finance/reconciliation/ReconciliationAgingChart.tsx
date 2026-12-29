import { HelpHint } from "@/shared/ui/HelpHint";
import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useCallback, useContext, useEffect } from "react";
import { FinanceRecordScope } from "../shared/financeRecordScope";
import { reconciliationsApi, type CheckAgeBucket } from "@/shared/api/reconciliations.api";
import type { ColumnsType } from "antd/es/table";
import type { Reconciliation } from "@/shared/api/types/finance";
import { columnKey } from "@/shared/lib/lists/listColumns";
import { hundredths } from "@/shared/lib/money";
import { useFinancePagination } from "../shared/useFinancePagination";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import "../shared/FinanceAgingChart.css";

const labels = ["0–7 天", "8–30 天", "31–60 天", "61 天以上"];
type AccountScope = { id?: number; name?: string; start?: string; end?: string };

export function ReconciliationAgingChart({ buckets, onSelect }: { buckets: CheckAgeBucket[]; onSelect: (age: number) => void }) {
  const mobile = useH5Viewport();
  const total = buckets.reduce((sum, bucket) => sum + (hundredths(bucket.amount) ?? 0n), 0n);
  function share(amount: string) {
    if (!total) return "0%";
    const tenths = ((hundredths(amount) ?? 0n) * 1000n + total / 2n) / total;
    return Number(tenths) / 10 + "%";
  }
  if (mobile && buckets.every(bucket => bucket.count === 0)) {
    return <H5PeriodTrendEmpty label="未核销差异账龄">暂无未核销差异</H5PeriodTrendEmpty>;
  }
  const maximum = Math.max(1, ...buckets.map(bucket => Number(bucket.amount)));
  return <section className="finance-aging" aria-label="未核销差异账龄">
    <h3><HelpHint label="未核销差异账龄" text="未核销差异账龄">按登记日至今分档 · 逐笔差异绝对值合计</HelpHint></h3>
    {!mobile && <div className="reconciliation-aging__legend">登记账龄 · 差异绝对值合计 / 笔数 / 金额占比</div>}
    {buckets.map(bucket => <button key={bucket.age} type="button" className="finance-aging__bucket"
      data-overdue={!mobile && bucket.age >= 2 && bucket.count > 0 || undefined}
      title={labels[bucket.age] + "差异"} disabled={!bucket.count} onClick={() => onSelect(bucket.age)}>
      <span>{labels[bucket.age]}</span>
      <svg aria-hidden="true" viewBox="0 0 100 8" preserveAspectRatio="none">
        <rect width={Number(bucket.amount) / maximum * 100} height="8" />
      </svg>
      <span><MoneyText value={bucket.amount} yuan /> · {bucket.count} 笔{!mobile &&
        <strong className="reconciliation-aging__share" aria-label={"金额占比 " + share(bucket.amount)}>{share(bucket.amount)}</strong>}</span>
    </button>)}
  </section>;
}

export function ReconciliationAgeDetails({ age, scope, columns, processing, close }: {
  age: number;
  scope?: AccountScope;
  columns: ColumnsType<Reconciliation>;
  processing: boolean;
  close: () => void;
}) {
  const recordId = useContext(FinanceRecordScope);
  const mobile = useH5Viewport();
  const fetchPage = useCallback(async (params: { limit: number; offset: number }) => {
    const filter = recordId ? { record_id: recordId } : { pool_id: scope?.id, start: scope?.start, end: scope?.end };
    const result = await reconciliationsApi.page({ ...filter, age, ...params });
    return { ...result, totals: result.aging?.find(bucket => bucket.age === age)?.amount };
  }, [age, recordId, scope]);
  const { items, ready, error, paging, totals, load, setPage } = useFinancePagination(fetchPage, !processing);
  // 处理弹窗接管时保留分页，关闭后重新读取，空末页由共享分页逻辑回退。
  useEffect(() => { if (!processing) void load(); }, [processing, load]);
  if (processing) return null;
  const registered: ColumnsType<Reconciliation>[number] = {
    title: "登记时间", dataIndex: "created_at", render: value => formatDateTimeMinute(value),
  };
  const reason: ColumnsType<Reconciliation>[number] = {
    title: "登记原因", key: "reason", render: (_, row) => row.registration_reason ?? row.reason ?? "—",
  };
  const fields = ["pool", "reconciled_on", "system_balance", "statement_balance", "difference", "operator"];
  const detailColumns: ColumnsType<Reconciliation> = mobile ? [
    registered,
    { title: "资金账户", key: "pool", render: (_, row) => row.account_label || `账户 ${row.pool_id}` },
    { title: "对账日期", dataIndex: "reconciled_on" },
    { title: "差异", key: "difference", align: "right", render: (_, row) => <MoneyText value={row.difference} yuan /> },
    reason,
  ] : [
    { ...registered, width: 154 },
    ...columns.filter(column => fields.includes(columnKey(column))),
    { ...reason, width: 156 },
    ...columns.filter(column => column.key === "actions").map(column => ({ ...column, width: 176 })),
  ];
  const account = recordId ? "审计原记录" : scope?.name || (scope?.id ? `账户 ${scope.id}` : "全部资金账户");
  return <BusinessActionModal open title={labels[age] + "未核销记录"} onCancel={close}
    footer={<button type="button" className="funds-detail-link" onClick={close}>返回对账</button>}>
    <ErrorBanner error={error} onRetry={() => void load()} />
    {ready && <div className={mobile ? undefined : "reconciliation-aging__summary"}>
      {!mobile && <strong>{account} · {scope?.start && scope.end ? `${scope.start} 至 ${scope.end}` : "全部日期"}</strong>}
      <span>共 {paging.total} 笔 · 逐笔差异绝对值合计 <MoneyText value={totals} yuan strong /></span>
    </div>}
    <DataTable<Reconciliation> rows={ready ? items : []} controlledPaging page={paging.page} pageSize={paging.pageSize}
      total={paging.total} onPageChange={setPage} rowKey="id" loading={!ready && !error} loadFailed={Boolean(error)}
      emptyText="该账龄暂无未核销记录" scroll={mobile ? undefined : { x: 1180 }}
      h5Summary={["created_at", "pool", "difference"]} columns={detailColumns} />
  </BusinessActionModal>;
}
