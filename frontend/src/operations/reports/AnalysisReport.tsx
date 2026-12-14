import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { ColumnsType } from "antd/es/table";
import { reportsApi } from "@/shared/api/reports.api";
import type { AnalysisDimension, AnalysisRow } from "@/shared/api/types/reporting";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { ORDER_TYPE_LABEL } from "@/shared/lib/labels";
import { DataTable, ErrorBanner, HelpHint, MoneyText } from "@/shared/ui";
import { ListPanelCard } from "@/shared/ui/ListPanelCard";
import { useSession } from "@/shared/state/session";
import { ReportExportButton } from "./ReportExportButton";
import { ReportEmpty, type ReportRange, useReport } from "./shared";

const descriptions = {
  game: ["游戏分析", "游戏", "按已核算订单的游戏分组，按利润从高到低排列。"],
  channel: ["渠道分析", "渠道区服", "统计账号的渠道区服，不代表获客来源。"],
  customer: ["客户分析", "购买频次", "按期内已核算订单的买家或分期客户统计订单数，多买家订单单列，不参与购买次数判定。"],
  efficiency: ["资金效率", "业务类型", "成本回报率为订单利润除以总支出。零本金业务及非正支出不计算。周期为交易至核算的天数。"],
  stock: ["库存分析", "游戏", "仅统计所选期间入库且今天仍在库的订单。占用为已入账支出减收入。"],
  age: ["库龄分析", "库龄", "按今天距入库日的自然天数分组，仅统计所选期间入库且仍在库的订单。"],
  risk: ["风险分析", "亏损业务", "仅统计所选期间已核算且利润为负的订单，亏损最多的业务排在前面。"],
  ranking: ["人员排名", "订单负责人", "按负责人名下已核算的订单利润降序排名，个人分润请查看分润对账。"],
  performance: ["业绩明细", "负责人 / 业务", "按订单负责人和业务类型拆分已核算订单，单均利润按订单数计算。"],
} as const;

export function AnalysisReport({ dimension, range }: { dimension: AnalysisDimension; range: ReportRange }) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const { params, picker } = range;
  const { data, loading, error, reload } = useReport(() => reportsApi.analysis(dimension, params),
    [dimension, params.from, params.to], Array.isArray);
  const { gameLabel, channelLabel } = useGameReferences();
  const [title, heading, help] = descriptions[dimension];
  const inventory = dimension === "stock" || dimension === "age";
  const label = (row: AnalysisRow) => {
    if (dimension === "stock" || dimension === "game") return gameLabel(row.name);
    if (dimension === "channel") return channelLabel(row.name);
    if (dimension === "risk" || dimension === "efficiency") return ORDER_TYPE_LABEL[row.name] ?? row.name;
    return row.kind ? row.name + " / " + (ORDER_TYPE_LABEL[row.kind] ?? row.kind) : row.name;
  };
  const money = (title: string, key: "profit" | "cost" | "income" | "average") => ({
    title, key, dataIndex: key, align: "right" as const, render: (value: string) => <MoneyText value={value} tone={mobile && (key === "profit" || key === "average") ? "auto" : "plain"} strong={mobile && key === "profit"} />,
  });
  const columns: ColumnsType<AnalysisRow> = [
    { title: heading, dataIndex: "name", key: "name", render: (_, row) => label(row) },
    { title: inventory ? "在库数" : "订单数", key: "count", dataIndex: "count" },
  ];
  if (inventory) columns.push(money("在库占用", "cost"),
    { title: "平均库龄（天）", key: "days", dataIndex: "days" },
    { title: "超过 30 天", key: "overdue", dataIndex: "overdue" });
  else {
    columns.push(money("收入", "income"), money("支出", "cost"), money("订单利润", "profit"),
      money("单均利润", "average"), { title: "亏损单数", key: "losses", dataIndex: "losses" },
      { title: dimension === "efficiency" ? "成本回报率" : "利润率", key: "rate", dataIndex: "rate",
        render: (v: string | null) => v == null ? "—" : v + "%" });
    if (dimension === "efficiency") columns.push({ title: "平均周期（天）", key: "days", dataIndex: "days" });
  }
  return <ListPanelCard desktopLayout="report" title={title} help={mobile ? undefined : help}
    primaryControl={mobile ? <>{picker}<HelpHint label={title}>{help}</HelpHint></> : picker}
    exportAction={can("report.export") && <ReportExportButton name={`analysis/${dimension}`} filename={title} params={params} />}
    notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}>
    <DataTable<AnalysisRow> className="analysis-records" columns={columns} rows={data ?? []} rowKey="key" loading={loading}
      h5Summary={columns.map(col => String(col.key))} resetKey={JSON.stringify([dimension, params])}
      pagination={false} page={1} pageSize={data?.length || 1} total={data?.length ?? 0} onPageChange={() => undefined}
      emptyText={error ? "报表加载失败" : <ReportEmpty range={range} message="所选区间暂无记录" />} />
  </ListPanelCard>;
}
