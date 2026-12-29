import { DetailLoading } from "@/shared/ui/PageLoading";
import { BalanceDetailModal } from "./BalanceDetailModal";
import { BalanceNavigation } from "./balanceReturn";
import { ReportTrendEmpty } from "@/shared/ui/charts/ReportTrendEmpty";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useContext, useEffect, useState } from "react";
import { poolsApi, type DailyBalance } from "@/shared/api/pools.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import type { FinanceOverview } from "@/shared/api/types/finance";
import { money } from "@/shared/lib/format";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { ReportTrendChart } from "@/shared/ui/charts/ReportTrendChart";

export function AvailableBalanceTrend({ overview, onAccount }: {
  overview: FinanceOverview; onAccount?: (pool: number, day: string) => void;
}) {
  const mobile = useH5Viewport();
  const { restore, remember } = useContext(BalanceNavigation);
  const [pool, setPool] = useState<number | undefined>(mobile ? undefined : restore?.pool);
  const [days, setDays] = useState<DailyBalance[]>();
  const [date, setDate] = useState<string | undefined>(mobile ? undefined : restore?.day);
  const detail = days?.find(row => row.day === date);
  const [error, setError] = useState<NormalizedError>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    setDays(undefined);
    setError(undefined);
    poolsApi.balanceTrend().then(result => {
      if (current) setDays(result.days);
    }).catch(cause => { if (current) setError(normalizeError(cause)); });
    return () => { current = false; };
  }, [overview, revision]);
  const accounts = overview.items;
  const points = (days ?? []).map((row, offset) => {
    const account = row.accounts.find(item => item.pool_id === pool);
    const balance = pool === undefined ? row.balance : account?.balance;
    return { date: row.day, offset, value: balance == null ? null : Number(balance),
      display: balance == null ? "—" : money(balance),
      annotation: (pool === undefined ? row.accounts.some(item => item.calibrated) : account?.calibrated) ? "余额校准" : undefined };
  });
  const empty = Boolean(days) && (mobile ? points.every(point => point.value === null) : points.length === 0);
  const last = empty ? undefined : points[points.length - 1];
  return <div className="daily-funds-trend">
    <ToolbarSelect aria-label="余额趋势账户" allowClear placeholder="全部可见账户" value={pool}
      options={accounts.map(account => ({ value: account.pool_id, label: account.pool_name }))}
      onChange={value => { remember(); setDate(undefined); setPool(value === undefined ? undefined : Number(value)); }} />
    <ErrorBanner error={error} onRetry={() => setRevision(value => value + 1)} />
    {!days && !error && <DetailLoading message="正在加载可用余额走势" />}
    {empty && <ReportTrendEmpty>当前业务期间暂无余额数据</ReportTrendEmpty>}
    {last && <><span className="muted">截至 {last.date} · 期末余额 {last.display} 元 · ◆ 余额校准</span>
      <ReportTrendChart key={pool ?? "all"} points={points} label="每日可用余额" unit="元" selectedDate={last.date}
        onSelectDate={day => setDate(day)} />
      <div className="daily-funds-values">
        <ToolbarSelect aria-label="查看余额明细日期" placeholder="选择日期查看账户明细"
          options={points.map(point => ({ value: point.date, label: point.date + (point.annotation ? " · 余额校准" : "") }))}
          onChange={day => setDate(day)} />
      </div>
    </>}
    {detail && !mobile && <BalanceDetailModal overview={overview} detail={detail} pool={pool} close={() => setDate(undefined)}
      onAccount={onAccount && (id => onAccount(id, detail.day))} />}
    {detail && mobile && <BusinessActionModal open title={`${detail.day} 账户明细`} onCancel={() => setDate(undefined)}
      footer={<button type="button" className="funds-detail-link" onClick={() => setDate(undefined)}>返回走势</button>}>
      <p>期末余额 <MoneyText value={pool === undefined ? detail.balance : detail.accounts.find(row => row.pool_id === pool)?.balance} yuan strong /></p>
      <DataTable rows={detail.accounts.filter(row => pool === undefined || row.pool_id === pool)} rowKey="pool_id" pagination={false}
        h5Summary={["account", "balance", "calibrated"]} emptyText="暂无可见资金账户" columns={[
          { title: "资金账户", key: "account", render: (_, row) => accounts.find(account => account.pool_id === row.pool_id)?.pool_name ?? `账户 ${row.pool_id}` },
          { title: "期末余额", key: "balance", align: "right", render: (_, row) => onAccount
            ? <button type="button" className="funds-detail-link" onClick={() => onAccount(row.pool_id, detail.day)}><MoneyText value={row.balance} yuan /></button>
            : <MoneyText value={row.balance} yuan /> },
          { title: "累计校准", key: "adjustment", align: "right", render: (_, row) => <MoneyText value={row.adjustment} yuan /> },
          { title: "当日校准", key: "calibrated", render: (_, row) => row.calibrated ? "余额校准" : "—" },
        ]} />
    </BusinessActionModal>}
  </div>;
}
