import { BarChartOutlined, UserOutlined } from "@ant-design/icons";
import { MetricArt, type MetricIllustration } from "@/shared/ui/MetricArt";
import "./H5AnalysisDetail.css";

const illustrations = {
  daily: ["chart", "blue"],
  buyers: ["team", "blue"],
  orders: ["list", "blue"],
  loss: ["shield", "orange"],
  cycle: ["clock", "blue"],
} satisfies Record<string, MetricIllustration>;

export function H5AnalysisTitle({ kind, title, period }: {
  kind: keyof typeof illustrations; title: string; period?: string;
}) {
  // 订单标题的最后一段是明细名称，保留分组名中可能出现的分隔符。
  const separator = " · ";
  const split = period ? -1 : title.lastIndexOf(separator);
  const context = period ?? (split < 0 ? "" : title.slice(0, split));
  return <span className="h5-analysis-title">
    <MetricArt illustration={illustrations[kind]} />
    {context && <span className={period ? "h5-analysis-period" : "h5-analysis-group"}>{context}</span>}
    <strong>{split < 0 ? title : title.slice(split + separator.length)}</strong>
  </span>;
}

export function H5BuyerLabel() {
  return <><UserOutlined aria-hidden /><span>买家</span></>;
}

export function H5RecognizedProfitLabel({ children }: { children: string }) {
  return <><BarChartOutlined aria-hidden />{children}</>;
}
