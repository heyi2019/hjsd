import { useCallback, useEffect, useState } from "react";
import type { ColumnsType } from "antd/es/table";
import { studioExpensesApi, type StudioCategoryAmounts, type StudioComparison, type StudioRange } from "@/shared/api/studioExpenses.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { useListViewColumns } from "@/shared/lib/listColumns";
import { isDecimalString } from "@/shared/lib/money";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { ListPanelCard } from "@/shared/ui/ListPanelCard";
import { StudioComparisonDetails } from "./StudioComparisonDetails";

const periods = { current: "本期", previous: "上期", change: "差额" } as const;
type Metric = keyof typeof periods;
export type ComparisonSelection = {
  amounts: StudioCategoryAmounts; category: string; direction: "IN" | "OUT"; range: StudioRange; currentStart: string; title: string; both: boolean;
};

export function StudioComparisonPanel({ active, revision, startDay, label, poolNames }: {
  active: boolean; revision: number; startDay: number; label: (code: string, direction: string) => string | undefined;
  poolNames: ReadonlyMap<number, string>;
}) {
  const request = useRecoverableQuery(active);
  const [data, setData] = useState<StudioComparison>();
  const [error, setError] = useState<NormalizedError>();
  const [loading, setLoading] = useState(false);
  const [selection, setSelection] = useState<ComparisonSelection>();
  const reload = useCallback(async () => {
    const token = request.start();
    setLoading(true);
    setError(undefined);
    try {
      const result = await studioExpensesApi.comparison();
      if (!result?.current?.from_date || !result.current.to_date || !result.previous?.from_date || !result.previous.to_date
        || !Array.isArray(result.items) || !result.items.every(row => row.category && ["IN", "OUT"].includes(row.direction)
          && [row.current, row.previous, row.change].every(isDecimalString))) throw new Error("科目对比数据不完整");
      if (request.isCurrent(token)) setData(result);
    } catch (err) {
      if (request.isCurrent(token)) {
        setError(normalizeError(err));
        request.onFailure(token, err, reload);
      }
    } finally {
      if (request.isCurrent(token)) setLoading(false);
    }
  }, [request]);
  useEffect(() => {
    if (active) void reload();
    return () => request.invalidate();
  }, [active, revision, startDay, request, reload]);

  const amountCell = (key: Metric, row: StudioCategoryAmounts) => {
    const name = label(row.category, row.direction) ?? row.category;
    const title = name + " · " + (row.direction === "IN" ? "收入" : "支出") + " · " + periods[key];
    return <button type="button" className="funds-detail-link studio-comparison-amount" aria-label={title}
      disabled={loading || !data} onClick={() => data && setSelection({
        amounts: row, category: row.category, direction: row.direction, title, both: key === "change", currentStart: data.current.from_date,
        range: key === "change" ? { from_date: data.previous.from_date, to_date: data.current.to_date } : data[key],
      })}><MoneyText value={row[key]} /></button>;
  };
  const { arrange } = useListViewColumns("STUDIO_COMPARISON");
  const columns: ColumnsType<StudioCategoryAmounts> = [
    { title: "科目", key: "category", render: (_, row) => label(row.category, row.direction) ?? row.category },
    { title: "收支", key: "direction", render: (_, row) => row.direction === "IN" ? "收入" : "支出" },
    { title: "本期", key: "current", align: "right", render: (_, row) => amountCell("current", row) },
    { title: "上期", key: "previous", align: "right", render: (_, row) => amountCell("previous", row) },
    { title: "差额", key: "change", align: "right", render: (_, row) => amountCell("change", row) },
  ];
  const visible = arrange(columns);
  return <ListPanelCard title="科目收支对比" className="studio-comparison" showH5Title>
    {data && !error && <div className="studio-comparison-periods muted">
      <span>本期 {data.current.from_date} 至 {data.current.to_date}</span>
      <span>上期 {data.previous.from_date} 至 {data.previous.to_date}</span>
    </div>}
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    <DataTable columns={visible} rows={error || !visible.length ? [] : data?.items ?? []} rowKey={row => JSON.stringify([row.direction, row.category])}
      h5Summary={visible.map(column => String(column.key))} pagination={false}
      loading={loading || (!data && !error)} loadFailed={!!error} emptyText={visible.length ? "这两个业务期间暂无工作室运营收支" : "当前没有可显示的列"} />
    {selection && <StudioComparisonDetails selection={selection} poolNames={poolNames} onClose={() => setSelection(undefined)} />}
  </ListPanelCard>;
}
