import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { usePanelPreload } from "@/shared/hooks/useIdlePreload";
import { PageLoading } from "@/shared/ui/PageLoading";
import { FinanceTotals } from "../shared/FinanceTotals";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5CapitalTotals } from "@h5/finance/studio/H5CapitalTotals";
import type { AmountCountItem } from "../shared/AmountCountSummary";
import { CashflowProof } from "@/finance/shared/ProofGallery";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { ColumnsType } from "antd/es/table";
import { canReadCapitalFlows } from "@/app/navigation";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { reportsApi } from "@/shared/api/reports.api";
import type { ReportDetailRow } from "@/shared/api/types/reporting";
import { useListDefaults, useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import type { PeriodState } from "@/shared/state/businessPeriod";
import { useSession } from "@/shared/state/session";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessPeriodPicker } from "@/shared/ui/BusinessPeriodPicker";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { TimeOrderControl } from "@/shared/ui/TimeOrderControl";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { CashflowRecordModal } from "../cashflow/CashflowRecordLink";
import { StudioQuickRegister } from "./StudioQuickRegister";

type CapitalType = "投资款" | "利润提取";
type CapitalFlow = ReportDetailRow & { category: CapitalType };
type PanelProps = { active: boolean; periodState: PeriodState; refreshFunds: () => Promise<void> };

export function CapitalPanel({ active, periodState, refreshFunds }: PanelProps) {
  const { can } = useSession();
  const [capital, setCapital] = useState<CapitalType>();
  const [revision, setRevision] = useState(0);
  function refresh() {
    setRevision(value => value + 1);
    void refreshFunds();
  }
  const actions = <>
    <ListActionButton permission="studio.invest" onClick={() => setCapital("投资款")}>注资</ListActionButton>
    <ListActionButton permission="studio.withdraw" onClick={() => setCapital("利润提取")}>提取利润</ListActionButton>
  </>;
  return <>
    {canReadCapitalFlows(can)
      ? <CapitalLedger active={active} periodState={periodState} actions={actions} revision={revision} refresh={refresh} />
      : <ListCard title="资本收支" extra={actions}>按实际收支登记，金额计入所选资金账户，不计入经营利润。</ListCard>}
    {active && capital && can(capital === "投资款" ? "studio.invest" : "studio.withdraw") &&
      <StudioQuickRegister capital={capital} onClose={() => setCapital(undefined)} onCreated={refresh} />}
  </>;
}

function CapitalLedger({ active, periodState, actions, revision, refresh }: Pick<PanelProps, "active" | "periodState"> & {
  actions: ReactNode; revision: number; refresh: () => void;
}) {
  const mobile = useH5Viewport();
  const { arrange } = useListViewColumns("CASHFLOW");
  const { sortDesc, setSortDesc, pageSize } = useListDefaults("CASHFLOW");
  const [record, setRecord] = useState<CapitalFlow>();
  const { from, to } = periodState.period ?? {};
  const [result, setLedger] = useState<{ from?: string; to?: string; rows: CapitalFlow[]; items: AmountCountItem[] }>();
  const ledger = result?.from === from && result?.to === to ? result : undefined;
  const rows = ledger?.rows ?? [];
  const [error, setError] = useState<NormalizedError>();
  const [loading, setLoading] = useState(true);
  const enabled = active && periodState.ready;
  usePanelPreload(enabled && !!ledger && !loading && !error);
  const query = useRecoverableQuery(enabled);
  const load = useCallback(async () => {
    const { token, signal } = query.startRead();
    setLoading(true);
    setError(undefined);
    try {
      const ledger = await reportsApi.capitalLedger({ from, to }, signal);
      const group = (direction: "IN" | "OUT", category: CapitalType) => {
        const result = ledger[direction];
        return {
          rows: result.items.map(row => ({ ...row, category })),
          summary: { label: category, direction: direction === "IN" ? "income" : "expense",
            amount: result.total, count: result.items.length } satisfies AmountCountItem,
        };
      };
      const groups = [group("IN", "投资款"), group("OUT", "利润提取")];
      if (query.isCurrent(token)) setLedger({
        from, to,
        rows: groups.flatMap(group => group.rows).sort((a, b) => b.day.localeCompare(a.day) || b.id - a.id),
        items: groups.map(group => group.summary),
      });
    } catch (cause) {
      if (!query.isCurrent(token)) return;
      setLedger(undefined);
      query.onFailure(token, cause, load);
      setError(normalizeError(cause));
    } finally {
      if (query.isCurrent(token)) setLoading(false);
    }
  }, [from, to, query]);
  useEffect(() => {
    if (enabled) void load();
    return () => query.invalidate();
  }, [enabled, load, query, revision]);

  const waitingForLedger = !ledger && !error && !periodState.error;
  if (!mobile && waitingForLedger) return <PageLoading immediate message="正在加载资本收支…" />;
  const columns: ColumnsType<CapitalFlow> = [
    { key: "flow_no", title: "流水号", dataIndex: "number", render: (number, row) => row.pool_id == null ? number :
      <button type="button" className="funds-detail-link" onClick={() => setRecord(row)}>{number}</button> },
    { key: "occurred_on", title: "日期", dataIndex: "day" },
    { title: "资金账户", dataIndex: "pool_name" },
    { title: "类别", dataIndex: "category" },
    { title: "金额", dataIndex: "amount", align: "right", render: amount => <MoneyText value={amount} /> },
    { title: "支付凭证", key: "proof_files", render: (_, row) => <CashflowProof number={row.number} studio /> },
  ];
  const ledgerView = (
    <ListPanelCard desktopLayout="summary" className="finance-capital-ledger" title="资本收支" showH5Title createAction={actions}
      stats={enabled && ledger && !error && !periodState.error && (mobile
        ? <H5CapitalTotals items={ledger.items} count={rows.length} />
        : <FinanceTotals scope="capital" status="ready" items={ledger.items} count={rows.length} />)}
      periodControl={<BusinessPeriodPicker label="资本收支日期区间" state={periodState} />}
      sortAction={<TimeOrderControl descending={sortDesc} onChange={setSortDesc} />}
      notices={<ErrorBanner error={error} onRetry={load} retrying={loading} />}>
      {waitingForLedger ? <div role="status" aria-label="正在加载资本收支"><H5ListSkeleton rows={3} /></div> :
      <DataTable<CapitalFlow> columns={arrange(columns)} rows={sortDesc ? rows : [...rows].reverse()}
        rowKey="number" pageSize={pageSize} resetKey={JSON.stringify([from, to, sortDesc])}
        h5Summary={["category", "amount", "occurred_on", "pool_name", "flow_no"]}
        retainResult={!!ledger} loading={loading && !periodState.error} loadFailed={!!error || !!periodState.error} />}
    </ListPanelCard>
  );
  return <>
    <RetainedPanel viewOnly active={active}>{ledgerView}</RetainedPanel>
    {active && record?.pool_id != null && <CashflowRecordModal number={record.number} poolId={record.pool_id}
      poolName={record.pool_name ?? "—"} close={() => setRecord(undefined)} onCapitalChanged={refresh} />}
  </>;
}
