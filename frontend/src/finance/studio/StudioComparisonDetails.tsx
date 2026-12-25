import { HelpHint } from "@/shared/ui/HelpHint";
import { useCallback, useEffect, useState } from "react";
import { CashflowRecordModal } from "../cashflow/CashflowRecordLink";
import { useSession } from "@/shared/state/session";
import type { ColumnsType } from "antd/es/table";
import { studioExpensesApi } from "@/shared/api/studioExpenses.api";
import type { Cashflow } from "@/shared/api/types/finance";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { useFinancePagination } from "../shared/useFinancePagination";
import type { ComparisonSelection } from "./StudioComparisonPanel";

export function StudioComparisonDetails({ selection, poolNames, onClose }: {
  selection: ComparisonSelection; poolNames: ReadonlyMap<number, string>; onClose: () => void;
}) {
  const { can } = useSession();
  const [record, setRecord] = useState<Cashflow>();
  const { category, direction, range, both, currentStart } = selection;
  const fetchPage = useCallback(async (paging: { limit: number; offset: number }) => {
    const result = await studioExpensesApi.summary({ category, effective_direction: direction,
      occurred_from: range.from_date, occurred_to: range.to_date, ...paging });
    return { items: result.items, total: result.count };
  }, [category, direction, range]);
  const { items, ready, loading, error, load, paging, setPage } = useFinancePagination(fetchPage);
  useEffect(() => { void load(); }, [load]);
  const columns: ColumnsType<Cashflow> = [
    ...(both ? [{ title: "期间", key: "period", render: (_: unknown, row: Cashflow) => row.occurred_on >= currentStart ? "本期" : "上期" }] : []),
    { title: "流水号", key: "flow_no", dataIndex: "flow_no", render: (number, row) => can("cashflow.read.studio")
      ? <button type="button" className="funds-detail-link" onClick={() => setRecord(row)}>{number}</button> : number },
    { title: "日期", key: "occurred_on", dataIndex: "occurred_on" },
    { title: "资金账户", key: "pool", render: (_, row) => poolNames.get(row.pool_id) ?? `账户 ${row.pool_id}` },
    { title: "科目计入金额", key: "amount", align: "right", render: (_, row) =>
      <MoneyText value={row.source_type === "REVERSAL" ? "-" + row.amount : row.amount} yuan /> },
  ];
  return <><BusinessActionModal open={!record} title={selection.title + "流水"} h5Sheet="adaptive" width={840} onCancel={onClose}
    footer={<button type="button" className="funds-detail-link studio-comparison-back" onClick={onClose}>返回科目对比</button>}>
    <p className="muted">{range.from_date} 至 {range.to_date}</p>
    {both && <p className="finance-detail-context">本期小计 <MoneyText value={selection.amounts.current} yuan /> − 上期小计 <MoneyText value={selection.amounts.previous} yuan /> = <HelpHint label="差额" text="差额">差额按本期减上期计算。</HelpHint> <MoneyText value={selection.amounts.change} yuan strong /></p>}
    <ErrorBanner error={error} onRetry={load} retrying={loading} />
    <DataTable columns={columns} rows={error ? [] : items} rowKey="id"
      h5Summary={columns.map(column => String(column.key))} loading={loading || (!ready && !error)}
      controlledPaging page={paging.page} pageSize={paging.pageSize} total={paging.total} onPageChange={setPage}
      loadFailed={!!error} emptyText="该科目在所选期间暂无流水" />
  </BusinessActionModal>{record && <CashflowRecordModal number={record.flow_no} poolId={record.pool_id}
    poolName={poolNames.get(record.pool_id) ?? `账户 ${record.pool_id}`} close={() => setRecord(undefined)} />}</>;
}
