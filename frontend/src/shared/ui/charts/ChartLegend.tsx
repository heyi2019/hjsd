import type { ReactNode } from "react";
import "./ChartLegend.css";

export function ChartLegendMarker({ color, size = 9, className }: {
  color: string;
  size?: number;
  className?: string;
}) {
  return <svg className={className} width={size} height={size} viewBox="0 0 10 10" aria-hidden>
    <circle cx="5" cy="5" r="5" fill={color} />
  </svg>;
}

export function ChartLegend({ items, detail, className }: {
  items: readonly { label: string; color: string }[];
  detail?: ReactNode;
  className?: string;
}) {
  return <div className={className ? `chart-legend ${className}` : "chart-legend"}>
    {items.map(({ label, color }) => <span className="chart-legend__item" key={label}>
      <ChartLegendMarker color={color} /><span>{label}</span>
    </span>)}
    {detail}
  </div>;
}
