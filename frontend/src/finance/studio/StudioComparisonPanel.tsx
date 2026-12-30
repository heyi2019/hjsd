import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { BarChartOutlined, CalendarOutlined } from "@ant-design/icons";
import "@h5/finance/studio/H5StudioComparison.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useCallback, useEffect, useState } from "react";
import type { ColumnsType } from "antd/es/table";
import { studioExpensesApi, type StudioCategoryAmounts, type StudioComparison, type StudioRange } from "@/shared/api/studioExpenses.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { isDecimalString } from "@/shared/lib/money";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { StudioComparisonDetails } from "./StudioComparisonDetails";

const periods = { current: "本期", previous: "上期", change: "差额" } as const;
type Metric = keyof typeof periods;
export type ComparisonSelection = {
  amounts: StudioCategoryAmounts; category: string; direction: "IN" | "OUT"; range: StudioRange; currentStart: string; title: string; both: boolean;
};

export function StudioComparisonPanel({ active, waitingForLedger, revision, startDay, label, poolNames }: {
  waitingForLedger?: boolean;
  active: boolean; revision: number; startDay: number; label: (code: string, direction: string) => string | undefined;
  poolNames: ReadonlyMap<number, string>;
}) {
  const request = useRecoverableQuery(active);
  const [data, setData] = useState<StudioComparison>();
  const [error, setError] = useState<NormalizedError>();
  const [loading, setLoading] = useState(true);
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

  const [direction, setDirection] = useState<"IN" | "OUT">("OUT");
  const [expanded, setExpanded] = useState(false);
  const amountCell = (key: Metric, row: StudioCategoryAmounts, chart = false) => {
    const name = label(row.category, row.direction) ?? row.category;
    const title = name + " · " + (row.direction === "IN" ? "收入" : "支出") + " · " + periods[key];
    return <button type="button" className="funds-detail-link studio-comparison-amount" aria-label={chart ? "图表 · " + title : title} title={title + " " + row[key] + " 元"}
      disabled={loading || !data} onClick={() => data && setSelection({
        amounts: row, category: row.category, direction: row.direction, title, both: key === "change", currentStart: data.current.from_date,
        range: key === "change" ? { from_date: data.previous.from_date, to_date: data.current.to_date } : data[key],
      })}><MoneyText value={row[key]} /></button>;
  };
  const { arrange } = useListViewColumns("STUDIO_COMPARISON");
  const mobile = useH5Viewport();
  const showDirection = mobile && arrange([{ key: "direction" }]).length > 0;
  const columns: ColumnsType<StudioCategoryAmounts> = [
    { title: "科目", key: "category", render: (_, row) => {
      const name = label(row.category, row.direction) ?? row.category;
      return showDirection ? `${name} · ${row.direction === "IN" ? "收入" : "支出"}` : name;
    } },
    { title: "收支", key: "direction", render: (_, row) => row.direction === "IN" ? "收入" : "支出" },
    { title: "本期", key: "current", align: "right", render: (_, row) => amountCell("current", row) },
    { title: "上期", key: "previous", align: "right", render: (_, row) => amountCell("previous", row) },
    { title: "差额", key: "change", align: "right", render: (_, row) => amountCell("change", row) },
  ];
  const visible = arrange(columns);
  const chartRows = (data?.items ?? []).filter(row => row.direction === direction).sort((a, b) => Math.abs(Number(b.change)) - Math.abs(Number(a.change)));
  const maximum = Math.max(1, ...chartRows.flatMap(row => [Math.abs(Number(row.current)), Math.abs(Number(row.previous))]));
  const emptyChart = `两个业务期间暂无${direction === "IN" ? "收入" : "支出"}科目`;
  const chartVisible = ["category", "direction", "current", "previous"].every(key => visible.some(column => column.key === key));
  const toggle = <div className="studio-chart-switch">{(["OUT", "IN"] as const).map(key => <button type="button" key={key}
        className="funds-detail-link" aria-pressed={direction === key} onClick={() => { setDirection(key); setExpanded(false); }}>
        {key === "IN" ? "收入" : "支出"}</button>)}</div>;
  const ranges = data && !error && <div className="studio-comparison-periods muted">
    {(["current", "previous"] as const).map(key => <span key={key}>
      {mobile ? <span className="h5-studio-period-label">{periods[key]}</span> : periods[key]} {data[key].from_date} 至 {data[key].to_date}
    </span>)}
  </div>;
  // 对比查询与主表并发，首次渲染让收支明细先提交。刷新时仍立即隐藏旧对比。
  const ready = !waitingForLedger && Boolean(data || error);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (!active || mounted || waitingForLedger) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setMounted(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [active, mounted, waitingForLedger]);
  if (!ready || !mounted) return null;
  return <ListPanelCard title="科目收支对比" className="studio-comparison" showH5Title>
    <ChartRegion loading={!data && !error} height={chartVisible ? (mobile ? 197 : 196) : 44}>
      {(!mobile || !chartVisible) && ranges}
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {data && !error && chartVisible && <section className="studio-compare-chart" aria-label="科目收支对比图">
      {mobile ? <>
        <div className="h5-studio-compare-heading">
          <h3><CalendarOutlined aria-hidden />期间对比</h3>
          {toggle}
        </div>
        {ranges}
      </> : toggle}
      {(expanded ? chartRows : chartRows.slice(0, 5)).map(row => <div key={row.category}>
        <strong>{label(row.category, direction) ?? row.category}</strong>
        {(["current", "previous"] as const).map(key => <div key={key} className="studio-chart-line">
          <span>{periods[key]}</span><svg className="studio-chart-track" aria-hidden="true" viewBox="0 0 100 10" preserveAspectRatio="none">
            <rect width={Math.abs(Number(row[key])) / maximum * 100} height="10" /></svg>{amountCell(key, row, true)}
        </div>)}
      </div>)}
      {!chartRows.length && (mobile ? <div className="h5-studio-chart-empty"><BarChartOutlined aria-hidden />{emptyChart}</div> : <span className="muted">{emptyChart}</span>)}
      {chartRows.length > 5 && <button type="button" className="funds-detail-link" onClick={() => setExpanded(!expanded)}>
        {expanded ? "收起" : "查看全部科目"}</button>}
    </section>}
    </ChartRegion>
    <DataTable columns={visible} rows={error || !visible.length ? [] : data?.items ?? []} rowKey={row => JSON.stringify([row.direction, row.category])}
      className="h5-paired-records" h5Summary={["category", "change", "current", "previous"]} pagination={false}
      loading={loading || (!data && !error)} loadFailed={!!error} emptyText={visible.length ? "这两个业务期间暂无工作室运营收支" : "当前没有可显示的列"} />
    {selection && <StudioComparisonDetails selection={selection} poolNames={poolNames} onClose={() => setSelection(undefined)} />}
  </ListPanelCard>;
}
