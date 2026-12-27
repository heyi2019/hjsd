import { ArrowLeftOutlined, BarChartOutlined, CalendarOutlined, UserOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";
import type { CommissionReport } from "@/shared/api/types/reporting";
import { MetricArt, type MetricIllustration } from "@/shared/ui/statistics/MetricArt";
import { MoneyText } from "@/shared/ui/MoneyText";
import "./H5AnalysisDetail.css";
import "./H5CashflowDetail.css";
import "./H5MonthlyDetail.css";
import "./H5PerformanceDetail.css";

const illustrations = {
  daily: ["chart", "blue"],
  buyers: ["team", "blue"],
  orders: ["list", "blue"],
  loss: ["shield", "orange"],
  held: ["list", "blue"],
  cashflow: ["wallet", "orange"],
  cycle: ["clock", "blue"],
  stock: ["box", "blue"],
  overdue: ["clock", "orange"],
  investment: ["wallet", "blue"],
  withdrawal: ["coins", "blue"],
  income: ["coins", "blue"],
  expense: ["wallet", "orange"],
  performance: ["chart", "blue"],
  assigned: ["list", "blue"],
  commission: ["coins", "blue"],
  pending: ["clock", "orange"],
  unconfigured: ["shield", "orange"],
} satisfies Record<string, MetricIllustration>;

export function H5AnalysisTitle({ kind, title, period }: {
  kind: keyof typeof illustrations; title: string; period?: string;
}) {
  // 订单标题的最后一段是明细名称，保留分组名中可能出现的分隔符。
  const separator = " · ";
  const split = period || kind === "performance" ? -1 : title.lastIndexOf(separator);
  const context = period ?? (split < 0 ? "" : title.slice(0, split));
  return <span className="h5-analysis-title" role="heading" aria-level={2} aria-label={period ? undefined : title}>
    <MetricArt illustration={illustrations[kind]} />
    {context && <span className={period ? "h5-analysis-period" : "h5-analysis-group"}>{context}</span>}
    <strong>{split < 0 ? title : title.slice(split + separator.length)}</strong>
  </span>;
}

export const h5ReportCashflow = {
  wrapClassName: "h5-analysis-detail h5-analysis-detail--cashflow",
  title: <H5AnalysisTitle kind="cashflow" title="流水详情" />,
  backIcon: <ArrowLeftOutlined aria-hidden />,
};

const totalLabels = {
  loss: ["亏损单数", "亏损金额"],
  stock: ["在库数", "在库占用合计"],
  capital: ["报表金额", "流水合计"],
  monthly: ["月报金额", "明细合计"],
};

export function H5AnalysisTotals({ kind, count, amount, total, difference, sources }: {
  kind: keyof typeof totalLabels; count?: number; amount?: string; total: string | null;
  difference?: ReactNode; sources?: ReactNode;
}) {
  const [label, totalLabel] = totalLabels[kind];
  return <div className="h5-analysis-totals">
    <div>
      <span>{label}</span>{" "}
      <strong>{kind === "stock" || kind === "loss" ? <>{count}<small>单</small></> : <MoneyText value={amount} />}</strong>
    </div>
    <div>
      <span>{totalLabel}</span>{" "}
      <strong><MoneyText value={total} tone={kind === "loss" ? "auto" : "plain"} /></strong>
    </div>
    {difference && <div className="h5-analysis-difference">{difference}</div>}
    {sources && <div className="h5-monthly-sources">{sources}</div>}
  </div>;
}

export function H5CommissionSummary({ period, team, total }: {
  period: string; team: string; total?: CommissionReport["total"];
}) {
  return <section className="h5-commission-summary">
    <div className="h5-commission-scope" aria-label="查询范围">
      <span><CalendarOutlined aria-hidden />{period}</span>
      <span>{team}</span>
    </div>
    {total && <div className="h5-analysis-totals">
      <div><span>共</span><strong>{total.order_count}<small>单</small></strong></div>
      <div><span>个人分润合计</span><strong><MoneyText value={total.profit_base} strong /></strong></div>
    </div>}
  </section>;
}

export function H5BuyerLabel() {
  return <><UserOutlined aria-hidden /><span>买家</span></>;
}

export function H5RecognizedProfitLabel({ children }: { children: string }) {
  return <><BarChartOutlined aria-hidden />{children}</>;
}
