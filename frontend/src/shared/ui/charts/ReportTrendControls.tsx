import type { ReactNode } from "react";
import "@h5/shared/ui/charts/H5ReportTrend.css";
import "./ReportTrendChart.css";

export function ReportTrendControls({ selector, summary, action }: {
  selector?: ReactNode;
  summary: ReactNode;
  action?: ReactNode;
}) {
  return <div className="daily-trend__header report-trend-controls">
    {selector}
    <span>{summary}</span>
    {action}
  </div>;
}
