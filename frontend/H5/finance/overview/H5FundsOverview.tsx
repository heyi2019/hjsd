import { HelpHint } from "@/shared/ui/HelpHint";
import type { ReactNode } from "react";
import { CheckCircleFilled, ExclamationCircleFilled } from "@ant-design/icons";
import { compareMoney } from "@/shared/lib/money";
import { money } from "@/shared/lib/format";
import type { FinanceOverview } from "@/shared/api/types/finance";
import { MoneyText, StatRow } from "@/shared/ui";
import { h5FinanceTotalsClass } from "../shared/H5FinanceReport";
import { H5FundsPie } from "./H5FundsPie";
import "./H5FundsOverview.css";

export function H5FundsCapital(props: { overview: FinanceOverview; items: { label: string; onClick?: () => void; value: string }[]; help: ReactNode } | { failed: boolean }) {
  if ("failed" in props) return <section className="h5-funds-capital" aria-busy={!props.failed}>
    <span>资金总额</span> <strong>{props.failed ? "不可用" : "—"}</strong>
  </section>;
  const { overview, items } = props;
  return <section className="h5-funds-capital" aria-label="资金构成">
    <H5FundsPie total={overview.total_funds} asOf={overview.period.as_of} items={items} help={props.help} />
  </section>;
}

const movements = ["opening", "in", "out", "net"] as const;

function PeriodIcon({ kind }: { kind: typeof movements[number] | "heading" }) {
  return <svg aria-hidden="true" className={`h5-period-icon h5-period-icon--${kind}`} viewBox="0 0 24 24" fill="currentColor">
    {kind === "opening" ? <>
      <ellipse cx="12" cy="5" rx="8" ry="3.5" />
      {[6.5, 11, 15.5].map(y => <path key={y} transform={`translate(0 ${y})`}
        d="M4 1C7 4.7 17 4.7 20 1v2.5C20 8.2 4 8.2 4 3.5Z" />)}
    </> : kind === "heading" ? <>
      <rect x="2" y="13" width="5" height="9" rx="1.6" />
      <rect x="9.5" y="6" width="5" height="16" rx="1.6" />
      <rect x="17" y="1" width="5" height="21" rx="1.6" />
    </> : kind === "net" ? <>
      <path d="M2 18h4v5H2zm5-4h4v9H7zm5 1h4v8h-4zm5-5h4v13h-4z" />
      <path d="m2 14 7-6 4 2 7-7m-6 0h6v5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </> : <g fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 14v6q0 1 1 1h16q1 0 1-1v-6" />
      <path d="M12 2v13m-5-5 5 5 5-5" transform={kind === "out" ? "translate(0 17) scale(1 -1)" : undefined} />
    </g>}
  </svg>;
}

/** 划转和校准摘要只省略整元的 .00，保留非整元的分。 */
function movementAmount(value: string) {
  return <span className="ui-money">¥{money(value).replace(/\.00$/, "")}</span>;
}

export function H5FundsPeriod({ overview, items, help, onPending }: { onPending?: () => void; overview: FinanceOverview; help: ReactNode; items: { label: string; amount: string }[] }) {
  const Difference = onPending ? "button" : "div";
  const { period, open_count, open_difference } = overview;
  // 六位整数的净流入加上正号后，图标和金额需要分行。
  const amounts = items.map(item => item.amount);
  const layout = h5FinanceTotalsClass(...amounts)
    ?? (amounts.some(value => money(value).length >= 10) ? "h5-finance-totals--compact" : undefined);
  return <section aria-label="本期资金变化" className="h5-funds-period" data-net-positive={compareMoney(period.net, "0") === 1 || undefined}>
    <div className="h5-finance-heading">
      <PeriodIcon kind="heading" /><h2 aria-label="本期资金变化"><HelpHint label="本期资金变化" text="本期资金变化">{help}</HelpHint></h2>
      <span>{period.start} 至 {period.end}</span>
    </div>
    <StatRow className={layout}
      items={items.map((item, index) => ({ ...item, yuan: true, icon: <PeriodIcon kind={movements[index]} /> }))} />
    <div className="h5-funds-inline finance-period-transfers">
      <span>转入{movementAmount(period.transfer_in)}</span>
      <span>转出{movementAmount(period.transfer_out)}</span>
      <span>余额校准{movementAmount(period.adjustment)}</span>
    </div>
    <Difference onClick={onPending} type={onPending ? "button" : undefined} className="h5-funds-open" data-pending={open_count > 0 || undefined}>
      {open_count > 0 ? <ExclamationCircleFilled aria-hidden /> : <CheckCircleFilled aria-hidden />}
      <span>累计待核销对账差异</span>
      <strong>{open_count} 笔</strong>
      {open_count > 0 && <span>逐笔绝对值合计<MoneyText value={open_difference} yuan strong /></span>}
    </Difference>
  </section>;
}
