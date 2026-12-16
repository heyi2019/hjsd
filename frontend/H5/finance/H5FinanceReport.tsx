import { useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { money } from "@/shared/lib/format";
import { H5TopbarContext } from "../shared/ui/H5Navigation";
import "./H5FinanceReport.css";

/** 按最长的千分位金额统一字号，避免汇总数字错行。 */
export function h5FinanceTotalsClass(...amounts: (string | undefined)[]) {
  const length = Math.max(...amounts.map(amount => money(amount).length));
  if (length >= 19) return "h5-finance-totals--stacked h5-finance-totals--wide";
  if (length >= 15) return "h5-finance-totals--stacked";
  if (length >= 13) return "h5-finance-totals--long";
  if (length >= 12) return "h5-finance-totals--compact";
  return undefined;
}

/** 标题已显示总数，仅在全部结果不超过最小分页档时省去分页栏。 */
export function h5FinancePagination(page: number, pageSize: number, count: number) {
  return page === 1 && count <= Math.min(10, pageSize) ? false : undefined;
}

export function H5FinanceList({ className, title, count, unit, extra, children }: {
  className: string;
  title: string;
  count: number | null;
  unit: "笔" | "人";
  extra?: ReactNode;
  children: ReactNode;
}) {
  const topbar = useContext(H5TopbarContext);
  return <section className={`h5-finance-list ${className}`}>
    {topbar && createPortal(<h1 className="ui-page-header__title h5-finance-title">资金中心</h1>, topbar)}
    <div className="h5-finance-heading">
      <h2>{title}</h2>
      {count !== null && <span>{count} {unit}</span>}
      {extra}
    </div>
    {children}
  </section>;
}
