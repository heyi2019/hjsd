import type { ReactNode } from "react";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import type { Permission } from "@/shared/state/session";
import "./ReportBars.css";

export type ReportBar = { key: string; label: string; value: number; display: string; onOpen?: (target: HTMLElement) => void };

export function ReportBars({ title, rows, selected, centered, control, permission }: {
  permission: Permission; title: string; rows: ReportBar[]; selected?: string | null; centered?: boolean; control?: ReactNode;
}) {
  const signed = centered || rows.some(row => row.value < 0);
  const origin = signed ? 50 : 0;
  const maximum = Math.max(...rows.map(row => Math.abs(row.value)), 0);
  return <section aria-label={title} className="visual-panel report-bars">
    <h3>{title}</h3>{control}
    {rows.map(row => {
      const length = maximum ? Math.abs(row.value) / maximum * (100 - origin) : 0;
      const content = <span className="report-bars__content"><span>{row.label}</span><svg aria-hidden className="report-bars__track" viewBox="0 0 100 18" preserveAspectRatio="none">
        <line x1={origin} x2={origin} y1="0" y2="18" stroke="var(--color-text-secondary)" vectorEffect="non-scaling-stroke" />
        <rect x={row.value < 0 ? origin - length : origin} y="5" width={length} height="8" rx="1"
          fill={row.value < 0 ? "var(--chart-5)" : "var(--chart-1)"} /></svg>
        <strong>{row.display}</strong></span>;
      return row.onOpen ? <PermissionButton permission={permission} key={row.key} type="text" className="report-bars__row" aria-pressed={row.key === selected}
        onClick={event => row.onOpen?.(event.currentTarget)}>{content}</PermissionButton> : <div className="report-bars__row" key={row.key}>{content}</div>;
    })}
  </section>;
}
