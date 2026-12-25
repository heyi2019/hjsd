import "./H5PeriodReport.css";

export function H5PeriodTrendEmpty({ children, label }: { children: string; label?: string }) {
  return label
    ? <section className="h5-period-empty" aria-label={label}>{children}</section>
    : <p className="h5-period-empty">{children}</p>;
}
