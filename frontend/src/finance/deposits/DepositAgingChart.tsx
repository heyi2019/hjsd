import { HelpHint } from "@/shared/ui/HelpHint";
import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useEffect, useState } from "react";
import { depositsApi, type DepositAgeBucket } from "@/shared/api/deposits.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import "../shared/FinanceAgingChart.css";

const labels = ["0–7 天", "8–30 天", "31–60 天", "61 天以上"];
const pageSize = 10;

export function DepositAgingChart({ buckets, poolId }: { buckets: DepositAgeBucket[]; poolId?: number }) {
  const mobile = useH5Viewport();
  const [age, setAge] = useState<number>();
  const activeBuckets = buckets.filter(bucket => bucket.count > 0);
  if (mobile && !activeBuckets.length) {
    return <H5PeriodTrendEmpty label="押金账龄">暂无在押记录</H5PeriodTrendEmpty>;
  }
  const maximum = Math.max(1, ...activeBuckets.map(bucket => Number(bucket.held)));
  return <section className="finance-aging" aria-label="押金账龄">
    <h3><HelpHint label="押金账龄" text="押金账龄">按交押日至今分档 · 当前账户范围内的剩余占用</HelpHint></h3>
    {!activeBuckets.length && <p className="muted">暂无在押记录</p>}
    {activeBuckets.map(bucket => <button key={bucket.age} type="button" className="finance-aging__bucket"
      title={labels[bucket.age] + "剩余占用"} onClick={() => setAge(bucket.age)}>
      <span>{labels[bucket.age]}</span>
      <svg aria-hidden="true" viewBox="0 0 100 8" preserveAspectRatio="none">
        <rect width={Number(bucket.held) / maximum * 100} height="8" />
      </svg>
      <span><MoneyText value={bucket.held} yuan /> · {bucket.count} 笔</span>
    </button>)}
    {age !== undefined && <DepositAgeDetails age={age} poolId={poolId} close={() => setAge(undefined)} />}
  </section>;
}

function DepositAgeDetails({ age, poolId, close }: { age: number; poolId?: number; close: () => void }) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof depositsApi.page>>>();
  const [error, setError] = useState<NormalizedError>();
  useEffect(() => {
    let current = true;
    setResult(undefined);
    setError(undefined);
    depositsApi.page({ age, pool_id: poolId, outstanding_only: true, limit: pageSize, offset: (page - 1) * pageSize })
      .then(data => { if (current) setResult(data); })
      .catch(cause => { if (current) setError(normalizeError(cause)); });
    return () => { current = false; };
  }, [age, page, poolId, revision]);
  return <BusinessActionModal open title={labels[age] + "押金明细"} h5Sheet="adaptive" onCancel={close}
    footer={<button type="button" className="funds-detail-link" onClick={close}>返回押金页</button>}>
    <ErrorBanner error={error} onRetry={() => setRevision(value => value + 1)} />
    {result && <p>共 {result.total} 笔 · 剩余合计 <MoneyText value={result.totals?.matched_held} yuan strong /></p>}
    <DataTable rows={result?.items ?? []} controlledPaging page={page} pageSize={pageSize} total={result?.total ?? 0}
      onPageChange={setPage} rowKey="id" loading={!result && !error} loadFailed={Boolean(error)} emptyText="该账龄暂无在押记录"
      h5Summary={["paid_on", "remaining", "counterparty"]} columns={[
        { title: "交押日", dataIndex: "paid_on" },
        { title: "合作方", key: "counterparty", render: (_, row) => row.counterparty_no ?? "待关联" },
        { title: "资金账户", dataIndex: "pool_name" },
        { title: "剩余占用", key: "remaining", align: "right", render: (_, row) => <MoneyText value={row.held_as_of_today} yuan /> },
      ]} />
  </BusinessActionModal>;
}
