import { useId, type ReactNode } from "react";
import type { AnalysisDimension } from "@/shared/api/types/reporting";
import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { InventoryMetricArt } from "@/shared/ui/statistics/InventoryMetricArt";
import "./H5Analysis.css";

const illustrations: Partial<Record<AnalysisDimension, ReactNode>> = {
  customer: <IndicatorArt inline kind="customers" />,
  stock: <InventoryMetricArt inline kind="stock" />,
  age: <InventoryMetricArt inline kind="aging" />,
  efficiency: <IndicatorArt inline kind="netProfit" />,
  performance: <IndicatorArt inline kind="teamResults" />,
};

/** 手机报表的维度标记，排名使用接口原顺序。 */
export function H5AnalysisLabel({ dimension, name, index }: { dimension: AnalysisDimension; name: string; index: number }) {
  const id = useId();
  const rank = index + 1;
  const art = illustrations[dimension];
  return <span className="analysis-label">
    {dimension === "ranking" ? <span className="analysis-rank" data-rank={rank} aria-label={`第 ${rank} 名`}>{rank}</span>
      : art ?? <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false" fill={`url(#${id})`}>
        <defs>
          <linearGradient id={id} x1=".22" y1="0" x2=".62" y2="1">
            <stop stopColor="currentColor" stopOpacity=".38" />
            <stop offset=".8" stopColor="currentColor" />
          </linearGradient>
        </defs>
        {dimension === "game" && <>
          <path d="M9 6h14c4 0 6 6 7 15 1 7-4 8-9 1H11c-5 7-10 6-9-1C3 12 5 6 9 6Z"/>
          <path d="M7 14h6m-3-3v6" stroke="white" strokeWidth="2" strokeLinecap="round"/>
          <circle cx="22" cy="12" r="1.6" fill="white"/><circle cx="25" cy="16" r="1.6" fill="white"/>
        </>}
        {dimension === "channel" && <>
          <path d="M16 8v7M7 23v-5q0-3 3-3h12q3 0 3 3v5" fill="none" stroke="currentColor" strokeWidth="2.5"/>
          <rect x="10" y="2" width="12" height="10" rx="3"/><rect x="1.5" y="20" width="11" height="10" rx="3"/>
          <rect x="19.5" y="20" width="11" height="10" rx="3"/>
        </>}
        {dimension === "risk" && <>
          <path d="M16 1.5 28 6v9q0 9-12 15-12-6-12-15V6Z"/>
          <path d="M16 9v7m0 5v.1" stroke="white" strokeWidth="3" strokeLinecap="round"/>
        </>}
      </svg>}
    <span>{name}</span>
  </span>;
}
