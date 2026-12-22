import { useEffect, useMemo, useState } from "react";
import { useFilterPagination } from "../../shared/hooks/useFilterPagination";
import { usePageCorrection } from "../../shared/hooks/usePageCorrection";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5AnalysisLabel } from "@h5/operations/reports/H5AnalysisLabel";
import type { ColumnsType } from "antd/es/table";
import { reportsApi } from "@/shared/api/reports.api";
import type { AnalysisDimension, AnalysisRow } from "@/shared/api/types/reporting";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { useListViewColumns } from "@/shared/lib/listColumns";
import { ORDER_TYPE_LABEL } from "@/shared/lib/labels";
import { DataTable, ErrorBanner, HelpHint, MoneyText } from "@/shared/ui";
import { ListPanelCard } from "@/shared/ui/ListPanelCard";
import { useSession } from "@/shared/state/session";
import { ReportExportButton } from "./ReportExportButton";
import { ReportEmpty, type ReportRange, useReport } from "./shared";

const profitMetrics = [
  ["count", "订单数"], ["income", "收入"], ["cost", "支出"], ["profit", "订单利润"],
  ["average", "单均利润"], ["losses", "亏损单数"],
] as const;
const marginMetrics = [...profitMetrics, ["rate", "利润率"]] as const;
const efficiencyMetrics = [...profitMetrics, ["rate", "成本回报率"], ["days", "平均周期（天）"]] as const;
const inventoryMetrics = [
  ["count", "在库数"], ["cost", "在库占用"], ["days", "平均库龄（天）"], ["overdue", "超过 30 天"],
] as const;

const descriptions = {
  game: ["游戏分析", "游戏", "按已核算订单的游戏分组，按利润从高到低排列。", marginMetrics],
  channel: ["渠道分析", "渠道区服", "统计账号的渠道区服，不代表获客来源。", marginMetrics],
  customer: ["客户分析", "购买频次", "按期内已核算订单的买家或分期客户统计订单数，多买家订单单列，不参与购买次数判定。", marginMetrics],
  efficiency: ["资金效率", "业务类型", "成本回报率为订单利润除以总支出。零本金业务及非正支出不计算。周期为交易至核算的天数。", efficiencyMetrics],
  stock: ["库存分析", "游戏", "仅统计所选期间入库且今天仍在库的订单。占用为已入账支出减收入。", inventoryMetrics],
  age: ["库龄分析", "库龄", "按今天距入库日的自然天数分组，仅统计所选期间入库且仍在库的订单。", inventoryMetrics],
  risk: ["风险分析", "亏损业务", "仅统计所选期间已核算且利润为负的订单，亏损最多的业务排在前面。", marginMetrics],
  ranking: ["人员排名", "订单负责人", "按负责人名下已核算的订单利润降序排名，个人分润请查看分润对账。", marginMetrics],
  performance: ["业绩明细", "负责人 / 业务", "按订单负责人和业务类型拆分已核算订单，单均利润按订单数计算。", marginMetrics],
} as const;

export function AnalysisReport({ dimension, range }: { dimension: AnalysisDimension; range: ReportRange }) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const { params, picker } = range;
  const resetKey = JSON.stringify([dimension, params]);
  const { page, pageSize, onPageChange } = useFilterPagination(resetKey, 20);
  const offset = (page - 1) * pageSize;
  const { data, loading, error, reload } = useReport(() => reportsApi.analysis(dimension, { ...params, limit: pageSize, offset }),
    [dimension, params.from, params.to, pageSize, offset], value => Array.isArray(value) || (Array.isArray(value?.items) && Number.isSafeInteger(value.total) && value.total >= 0));
  const paged = !Array.isArray(data);
  const rows = Array.isArray(data) ? data : data?.items;
  const resultTotal = Array.isArray(data) ? data.length : data?.total;
  const [lastTotal, setLastTotal] = useState<{ key: string; count: number }>();
  useEffect(() => {
    if (resultTotal !== undefined) setLastTotal({ key: resetKey, count: resultTotal });
  }, [resetKey, resultTotal]);
  const total = resultTotal ?? (lastTotal?.key === resetKey ? lastTotal.count : undefined);
  const correcting = usePageCorrection(page, pageSize, paged ? resultTotal : undefined, next => onPageChange(next, pageSize), { includeMobile: true });
  const { gameLabel, channelLabel } = useGameReferences();
  const [title, heading, help, metrics] = descriptions[dimension];
  const { arrange } = useListViewColumns(`RPT_ANALYSIS_${dimension.toUpperCase()}`, !mobile);
  const inventory = dimension === "stock" || dimension === "age";
  const label = (row: AnalysisRow) => {
    if (dimension === "stock" || dimension === "game") return gameLabel(row.name);
    if (dimension === "channel") return channelLabel(row.name);
    if (dimension === "risk" || dimension === "efficiency") return ORDER_TYPE_LABEL[row.name] ?? row.name;
    return row.kind ? row.name + " / " + (ORDER_TYPE_LABEL[row.kind] ?? row.kind) : row.name;
  };
  const money = (title: string, key: "profit" | "cost" | "income" | "average") => ({
    title, key, dataIndex: key, align: "right" as const,
    render: (value: string | null) => <MoneyText value={value}
      tone={key === "profit" ? "auto" : "plain"}
      strong={key === "profit" || (inventory && key === "cost")} />,
  });
  const ranks = useMemo(() => dimension === "ranking" ? new Map(rows?.map((row, index) => [row.key, (paged ? offset : 0) + index + 1])) : null, [dimension, rows, paged, offset]);
  const numericAlign = mobile ? undefined : "right";
  const columns: ColumnsType<AnalysisRow> = [
    { title: heading, dataIndex: "name", key: "name", render: (_, row, index) => mobile
      ? <H5AnalysisLabel dimension={dimension} name={label(row)} index={(ranks?.get(row.key) ?? index + 1) - 1} />
      : <span className="analysis-label">{dimension === "ranking" && <span className="analysis-rank">{ranks?.get(row.key) ?? index + 1}</span>}{label(row)}</span> },
  ];
  for (const [key, caption] of metrics) {
    if (key === "rate") {
      columns.push({ title: caption, key, dataIndex: key, align: numericAlign, render: (v: string | null) => v == null ? "—" : v + "%" });
    } else if (mobile && key === "days") {
      columns.push({ title: inventory ? "平均库龄" : "平均周期", key, dataIndex: key,
        render: (days: string | null) => days == null || days === "" ? "—" : `${days} 天` });
    } else if (key === "count" || key === "days" || key === "overdue" || key === "losses") {
      columns.push({ title: caption, key, dataIndex: key, align: numericAlign });
    } else {
      columns.push(money(caption, key));
    }
  }
  return <ListPanelCard desktopLayout="report" title={title} help={mobile ? undefined : help}
    titleExtra={!mobile && data && <span className="desk-count">共 {total} {dimension === "ranking" ? "人" : "项"}</span>}
    periodControl={picker} primaryControl={mobile ? <HelpHint label={title}>{help}</HelpHint> : undefined}
    exportAction={can(["ranking", "performance"].includes(dimension) ? "report.performance.export" : "report.export") && <ReportExportButton name={`analysis/${dimension}`} filename={title} params={mobile ? params : { ...params, desktop_columns: true }} />}
    notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}>
    <DataTable<AnalysisRow> loadFailed={Boolean(error)} className={`analysis-records analysis-records--${dimension}`} columns={arrange(columns)} rows={rows ?? []} rowKey="key" loading={loading || correcting}
      h5Summary={columns.map(col => String(col.key))} resetKey={resetKey}
      {...(paged ? { controlledPaging: true as const, page, total: total ?? 0, pageSize, onPageChange } : { controlledPaging: false as const, pageSize })}
      pagination={(total ?? 0) > 20 ? undefined : false}
      emptyText={error ? "报表加载失败" : <ReportEmpty range={range} message="所选区间暂无记录" />} />
  </ListPanelCard>;
}
