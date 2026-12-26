import { HelpHint } from "@/shared/ui/HelpHint";
import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useContext, useEffect, useState } from "react";
import { FinanceRecordScope } from "../shared/financeRecordScope";
import { reconciliationsApi, type CheckAgeBucket } from "@/shared/api/reconciliations.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import "../shared/FinanceAgingChart.css";

const labels = ["0–7 天", "8–30 天", "31–60 天", "61 天以上"];
const pageSize = 10;
type AccountScope = { id: number; start: string; end: string };

export function ReconciliationAgingChart({ buckets, scope }: { buckets: CheckAgeBucket[]; scope?: AccountScope }) {
  const mobile = useH5Viewport();
  const [age, setAge] = useState<number>();
  if (mobile && buckets.every(bucket => bucket.count === 0)) {
    return <H5PeriodTrendEmpty label="未核销差异账龄">暂无未核销差异</H5PeriodTrendEmpty>;
  }
  const maximum = Math.max(1, ...buckets.map(bucket => Number(bucket.amount)));
  return <section className="finance-aging" aria-label="未核销差异账龄">
    <h3><HelpHint label="未核销差异账龄" text="未核销差异账龄">按登记日至今分档 · 逐笔差异绝对值合计</HelpHint></h3>
    {buckets.map(bucket => <button key={bucket.age} type="button" className="finance-aging__bucket"
      title={labels[bucket.age] + "差异"} disabled={!bucket.count} onClick={() => setAge(bucket.age)}>
      <span>{labels[bucket.age]}</span>
      <svg aria-hidden="true" viewBox="0 0 100 8" preserveAspectRatio="none">
        <rect width={Number(bucket.amount) / maximum * 100} height="8" />
      </svg>
      <span><MoneyText value={bucket.amount} yuan /> · {bucket.count} 笔</span>
    </button>)}
    {age !== undefined && <ReconciliationAgeDetails age={age} scope={scope} close={() => setAge(undefined)} />}
  </section>;
}

function ReconciliationAgeDetails({ age, scope, close }: { age: number; scope?: AccountScope; close: () => void }) {
  const recordId = useContext(FinanceRecordScope);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof reconciliationsApi.page>>>();
  const [error, setError] = useState<NormalizedError>();
  useEffect(() => {
    let current = true;
    setResult(undefined);
    setError(undefined);
    const filter = recordId ? { record_id: recordId } : { pool_id: scope?.id, start: scope?.start, end: scope?.end };
    reconciliationsApi.page({ ...filter, age, limit: pageSize, offset: (page - 1) * pageSize })
      .then(data => { if (current) setResult(data); })
      .catch(cause => { if (current) setError(normalizeError(cause)); });
    return () => { current = false; };
  }, [age, page, scope, recordId, revision]);
  return <BusinessActionModal open title={labels[age] + "未核销记录"} h5Sheet="adaptive" onCancel={close}
    footer={<button type="button" className="funds-detail-link" onClick={close}>返回对账</button>}>
    <ErrorBanner error={error} onRetry={() => setRevision(value => value + 1)} />
    {result && <p>共 {result.total} 笔 · 逐笔差异绝对值合计 <MoneyText value={result.aging?.find(bucket => bucket.age === age)?.amount} yuan strong /></p>}
    <DataTable rows={result?.items ?? []} controlledPaging page={page} pageSize={pageSize} total={result?.total ?? 0}
      onPageChange={setPage} rowKey="id" loading={!result && !error} loadFailed={Boolean(error)} emptyText="该账龄暂无未核销记录"
      h5Summary={["created_at", "pool", "difference"]} columns={[
        { title: "登记时间", dataIndex: "created_at", render: value => formatDateTimeMinute(value) },
        { title: "资金账户", key: "pool", render: (_, row) => row.account_label || `账户 ${row.pool_id}` },
        { title: "对账日期", dataIndex: "reconciled_on" },
        { title: "差异", key: "difference", align: "right", render: (_, row) => <MoneyText value={row.difference} yuan /> },
        { title: "登记原因", key: "reason", render: (_, row) => row.registration_reason ?? row.reason ?? "—" },
      ]} />
  </BusinessActionModal>;
}
